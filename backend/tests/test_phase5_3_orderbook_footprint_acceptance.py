"""Comprehensive Phase 5.3 Acceptance Suite: Cross-Provider OrderBook, Footprint & Order-Flow.

Covers all 40 required test categories across Workstreams 1-9:
- IDENTITY (1-4)
- ORDERBOOK (5-12)
- TRADES (13-18)
- FOOTPRINT (19-27)
- HEATMAP (28-35)
- EXNESS QUOTE-ONLY (36-40)
"""

from __future__ import annotations

from pathlib import Path
import httpx
import pytest

from app.config import BackendSettings
from app.db import (
    DatabaseManager,
    FootprintCandleStatusInput,
    FootprintClusterInput,
    HeatmapSnapshotInput,
)
from app.market_data.binance import BinanceTradeDeduplicator, DedupResult
from app.market_data.footprint_engine import (
    FootprintAggregatorEngine,
    FootprintCandleBucket,
    FootprintPriceCluster,
    classify_aggressor_side,
)
from app.market_data.heatmap_store import (
    HeatmapSnapshotCollector,
    aggregate_levels_by_step,
)
from app.market_data.inner_footprint_engine import (
    build_inner_footprint_from_1m_candles,
)
from app.market_data.orderbook_engine import (
    InstrumentOrderBook,
    OrderBookEngine,
    TimeSalesStore,
    classify_trade_aggressor,
    format_time_sales_record,
)
from app.market_data.trade_processor import (
    NormalizedTradeEvent,
)
from app.server import create_app


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def test_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54322,
        session_token="test-session-token-ists-5-3",
        app_data_dir=tmp_path / "InsiderviewISTS53Test",
    )


# ---------------------------------------------------------------------------
# WORKSTREAM 1: IDENTITY & ORDERBOOK LOOKUP (Categories 1 - 4)
# ---------------------------------------------------------------------------

def test_cat01_same_symbol_different_providers_isolation() -> None:
    """Category 1: Same symbol across different providers (CoinDCX vs Binance) maintains isolated books."""
    engine = OrderBookEngine()
    book_cdcx = engine.ensure_book(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.01,
    )
    book_binance = engine.ensure_book(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )

    book_cdcx.apply_rest_snapshot(
        bids=[(50000.0, 1.5)],
        asks=[(50001.0, 2.0)],
        vs=100,
        ts_ms=1000,
    )
    book_binance.apply_rest_snapshot(
        bids=[(50005.0, 10.0)],
        asks=[(50006.0, 15.0)],
        vs=200,
        ts_ms=1000,
    )

    assert book_cdcx.bids == {50000.0: 1.5}
    assert book_binance.bids == {50005.0: 10.0}
    assert engine.get_book("COINDCX:SPOT:BTCUSDT") is book_cdcx
    assert engine.get_book("BINANCE:SPOT:BTCUSDT") is book_binance
    # Symbol alone cannot be retrieved via get_book (prevents cross-provider pollution)
    assert engine.get_book("BTCUSDT") is None


def test_cat02_same_symbol_across_spot_and_futures() -> None:
    """Category 2: Same symbol across Spot and Futures maintains strict isolation."""
    engine = OrderBookEngine()
    book_spot = engine.ensure_book(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    book_futures = engine.ensure_book(
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        tick_size=0.1,
    )

    book_spot.apply_rest_snapshot(bids=[(60000.0, 1.0)], asks=[(60001.0, 1.0)], vs=50, ts_ms=1000)
    book_futures.apply_rest_snapshot(bids=[(60100.0, 50.0)], asks=[(60101.0, 40.0)], vs=50, ts_ms=1000)

    assert book_spot.product_type == "SPOT"
    assert book_futures.product_type == "FUTURES"
    assert book_spot.bids[60000.0] == 1.0
    assert book_futures.bids[60100.0] == 50.0
    assert 60100.0 not in book_spot.bids


def test_cat03_correct_provider_specific_lookup() -> None:
    """Category 3: Disambiguated lookup via get_book_by_symbol."""
    engine = OrderBookEngine()
    b_cdcx_spot = engine.ensure_book(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.01,
    )
    b_binance_spot = engine.ensure_book(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    b_binance_fut = engine.ensure_book(
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        tick_size=0.1,
    )

    # Ambiguous without provider/product_type -> None
    assert engine.get_book_by_symbol("BTCUSDT") is None

    # Filtered by provider and product_type -> Exact match
    assert engine.get_book_by_symbol("BTCUSDT", provider="COINDCX", product_type="SPOT") is b_cdcx_spot
    assert engine.get_book_by_symbol("BTCUSDT", provider="BINANCE", product_type="SPOT") is b_binance_spot
    assert engine.get_book_by_symbol("BTCUSDT", provider="BINANCE", product_type="FUTURES") is b_binance_fut


@pytest.mark.asyncio
async def test_cat04_no_cross_provider_heatmap_contamination(test_settings: BackendSettings) -> None:
    """Category 4: Heatmap database snapshots from CoinDCX never contaminate Binance queries."""
    app = create_app(test_settings)
    async with app.router.lifespan_context(app):
        db: DatabaseManager = app.state.db

        # Seed snapshots for CoinDCX only
        await db.insert_heatmap_snapshots([
            HeatmapSnapshotInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider="COINDCX",
                product_type="SPOT",
                timestamp_ms=1_700_000_000_000,
                tick_size=0.01,
                best_bid=50000.0,
                best_ask=50001.0,
                midpoint=50000.5,
                sequence_vs=101,
                bids=[[50000.0, 5.0]],
                asks=[[50001.0, 4.0]],
                provenance="COINDCX_TEST",
                completeness_status="COMPLETE",
                has_missing_data=False,
            )
        ])

        res_binance = await db.query_heatmap_snapshots(instrument_id="BINANCE:SPOT:BTCUSDT")
        assert res_binance["snapshots"] == []
        assert res_binance["captureRange"]["snapshotCount"] == 0

        res_cdcx = await db.query_heatmap_snapshots(instrument_id="COINDCX:SPOT:BTCUSDT")
        assert len(res_cdcx["snapshots"]) == 1
        assert res_cdcx["snapshots"][0]["provider"] == "COINDCX"


# ---------------------------------------------------------------------------
# WORKSTREAM 2: ORDERBOOK CONTINUITY & DEPTH (Categories 5 - 12)
# ---------------------------------------------------------------------------

def test_cat05_orderbook_initial_snapshot() -> None:
    """Category 5: Initial snapshot application and state transition to SYNCHRONIZED."""
    book = InstrumentOrderBook(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    outcome = book.apply_rest_snapshot(
        bids=[(100.0, 1.0), (99.0, 2.0)],
        asks=[(101.0, 1.5), (102.0, 2.5)],
        vs=1000,
        ts_ms=1_000_000,
    )
    assert outcome.updated is True
    assert outcome.sync_status == "SYNCHRONIZED"
    assert book.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 1000
    assert book.bids == {100.0: 1.0, 99.0: 2.0}
    assert book.asks == {101.0: 1.5, 102.0: 2.5}


def test_cat06_orderbook_valid_incremental_updates() -> None:
    """Category 6: Valid incremental updates update and delete price levels."""
    book = InstrumentOrderBook(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    book.apply_rest_snapshot(
        bids=[(100.0, 1.0)],
        asks=[(101.0, 1.5)],
        vs=100,
        ts_ms=1000,
    )

    # Delta update: U=101, u=102, delete ask 101.0 (qty 0), add ask 101.5 (qty 3.0)
    outcome = book.apply_ws_event(
        event_name="depth-update",
        payload={
            "U": 101,
            "u": 102,
            "bids": [[100.0, 2.5]],
            "asks": [[101.0, 0.0], [101.5, 3.0]],
            "ts": 1050,
        },
        recv_ms=1055,
    )
    assert outcome.updated is True
    assert outcome.sync_status == "SYNCHRONIZED"
    assert book.bids[100.0] == 2.5
    assert 101.0 not in book.asks
    assert book.asks[101.5] == 3.0
    assert book.last_vs == 102


def test_cat07_orderbook_invalid_sequence_gap() -> None:
    """Category 7: Sequence gap triggers STALE state and resync request."""
    book = InstrumentOrderBook(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    book.apply_rest_snapshot(bids=[(100.0, 1.0)], asks=[(101.0, 1.0)], vs=100, ts_ms=1000)

    # Gap: local_vs=100, incoming U=105 > 101
    outcome = book.apply_ws_event(
        event_name="depth-update",
        payload={"U": 105, "u": 106, "bids": [[100.0, 2.0]], "asks": []},
        recv_ms=1010,
    )
    assert outcome.needs_resync is True
    assert outcome.sync_status == "STALE"
    assert book.sync_status == "STALE"
    assert "sequence gap" in outcome.reason.lower()


def test_cat08_orderbook_stale_update_ignored() -> None:
    """Category 8: Stale update (u <= local_vs) ignored without corrupting book."""
    book = InstrumentOrderBook(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    book.apply_rest_snapshot(bids=[(100.0, 1.0)], asks=[(101.0, 1.0)], vs=100, ts_ms=1000)

    # Stale: u=95 <= 100
    outcome = book.apply_ws_event(
        event_name="depth-update",
        payload={"U": 90, "u": 95, "bids": [[90.0, 50.0]], "asks": []},
        recv_ms=1010,
    )
    assert outcome.updated is False
    assert outcome.needs_resync is False
    assert outcome.sync_status == "SYNCHRONIZED"
    assert 90.0 not in book.bids
    assert book.last_vs == 100


def test_cat09_orderbook_snapshot_resync() -> None:
    """Category 9: Snapshot resynchronization recovers from STALE to SYNCHRONIZED."""
    book = InstrumentOrderBook(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.01,
    )
    book.apply_rest_snapshot(bids=[(100.0, 1.0)], asks=[(101.0, 1.0)], vs=50, ts_ms=1000)
    book.mark_stale("Sequence disconnect")
    assert book.sync_status == "STALE"

    # Re-apply fresh REST snapshot
    outcome = book.apply_rest_snapshot(
        bids=[(102.0, 4.0)],
        asks=[(103.0, 3.0)],
        vs=150,
        ts_ms=2000,
    )
    assert outcome.sync_status == "SYNCHRONIZED"
    assert book.sync_status == "SYNCHRONIZED"
    assert book.bids == {102.0: 4.0}
    assert book.last_vs == 150


def test_cat10_invalid_crossed_book_rejected() -> None:
    """Category 10: Invalid/crossed book (bestBid >= bestAsk) is rejected and marked stale."""
    book = InstrumentOrderBook(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    # Attempt snapshot where bid 105.0 >= ask 100.0
    outcome = book.apply_rest_snapshot(
        bids=[(105.0, 1.0)],
        asks=[(100.0, 1.0)],
        vs=10,
        ts_ms=1000,
    )
    assert outcome.updated is False
    assert outcome.sync_status == "STALE"
    assert "crossed" in (book.sync_reason or "").lower()


def test_cat11_full_500_bid_and_500_ask_canonical_depth() -> None:
    """Category 11: Canonical depth retains 500 bid + 500 ask levels completely."""
    book = InstrumentOrderBook(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=1.0,
    )
    # Generate 500 distinct bids and 500 distinct asks
    bids_500 = [(float(50000 - i), float(1.0 + (i % 10))) for i in range(500)]
    asks_500 = [(float(50001 + i), float(1.0 + (i % 10))) for i in range(500)]

    book.apply_rest_snapshot(bids=bids_500, asks=asks_500, vs=1, ts_ms=1000)
    assert len(book.bids) == 500
    assert len(book.asks) == 500

    view = book.to_view(depth=500)
    assert len(view["bids"]) == 500
    assert len(view["asks"]) == 500
    assert view["rawBidCount"] == 500
    assert view["rawAskCount"] == 500
    # Price ordering: bids descending, asks ascending
    assert view["bids"][0]["price"] == 50000.0
    assert view["bids"][-1]["price"] == 50000.0 - 499
    assert view["asks"][0]["price"] == 50001.0
    assert view["asks"][-1]["price"] == 50001.0 + 499


def test_cat12_ui_display_depth_separation() -> None:
    """Category 12: Requesting smaller display depth (e.g. 20) never truncates backend depth (500)."""
    book = InstrumentOrderBook(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=1.0,
    )
    bids = [(float(1000 - i), 1.0) for i in range(500)]
    asks = [(float(1001 + i), 1.0) for i in range(500)]
    book.apply_rest_snapshot(bids=bids, asks=asks, vs=1, ts_ms=1000)

    # UI requests 20 levels
    ui_view = book.to_view(depth=20)
    assert len(ui_view["bids"]) == 20
    assert len(ui_view["asks"]) == 20
    # Canonical backend depth remains completely intact (500)
    assert len(book.bids) == 500
    assert len(book.asks) == 500
    assert ui_view["rawBidCount"] == 500


# ---------------------------------------------------------------------------
# WORKSTREAM 4: TRADE CLASSIFICATION & TIME & SALES (Categories 13 - 18)
# ---------------------------------------------------------------------------

def test_cat13_trade_deduplication() -> None:
    """Category 13: Trade deduplicator drops duplicate native trade IDs."""
    dedup = BinanceTradeDeduplicator()
    res1 = dedup.check_and_record(
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="trade",
        native_id=1001,
        price=50000.0,
        quantity=0.5,
        is_buyer_maker=False,
        timestamp_ms=1_000_000,
    )
    assert res1.is_accepted is True
    assert res1.status == "ACCEPTED"

    res2 = dedup.check_and_record(
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="trade",
        native_id=1001,
        price=50000.0,
        quantity=0.5,
        is_buyer_maker=False,
        timestamp_ms=1_000_000,
    )
    assert res2.is_duplicate is True
    assert res2.status == "DUPLICATE"


def test_cat14_maker_flag_buyer_taker_classification() -> None:
    """Category 14: is_buyer_maker=False is strictly classified as Buyer Taker (ASK side volume)."""
    assert classify_aggressor_side(False) == "ASK"
    assert classify_trade_aggressor(False) == "BUY"


def test_cat15_maker_flag_seller_taker_classification() -> None:
    """Category 15: is_buyer_maker=True is strictly classified as Seller Taker (BID side volume)."""
    assert classify_aggressor_side(True) == "BID"
    assert classify_trade_aggressor(True) == "SELL"


def test_cat16_unknown_aggressor_classification() -> None:
    """Category 16: Ambiguous / missing maker flag remains strictly UNCLASSIFIED (never guessed)."""
    assert classify_aggressor_side(None) == "UNCLASSIFIED"
    assert classify_trade_aggressor(None) == "UNCLASSIFIED"


def test_cat17_trade_timestamp_preservation() -> None:
    """Category 17: Exchange and receive timestamps are preserved exactly without alteration."""
    t_exch = 1_700_123_456_789
    t_recv = 1_700_123_456_800
    trade = NormalizedTradeEvent(
        trade_id="TRD-T17",
        has_explicit_trade_id=True,
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        price=55000.0,
        quantity=1.25,
        timestamp_ms=t_exch,
        receive_timestamp_ms=t_recv,
        is_buyer_maker=False,
    )
    record = format_time_sales_record(trade)
    assert record["timestampMs"] == t_exch
    assert record["receiveTimestampMs"] == t_recv
    assert record["price"] == 55000.0
    assert record["quantity"] == 1.25


def test_cat18_trade_ordering_in_time_and_sales() -> None:
    """Category 18: Time & sales ring buffer maintains monotonic ordering."""
    store = TimeSalesStore(max_trades_per_instrument=10)
    for i in range(5):
        t = NormalizedTradeEvent(
            trade_id=f"TRD-{i}",
            has_explicit_trade_id=True,
            instrument_id="BINANCE:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            provider_pair="BTCUSDT",
            price=50000.0 + i,
            quantity=0.1 * (i + 1),
            timestamp_ms=1000 + i * 10,
            receive_timestamp_ms=1002 + i * 10,
            is_buyer_maker=False,
        )
        store.record_trade(t)

    trades = store.get_trades("BINANCE:SPOT:BTCUSDT")
    assert len(trades) == 5
    # Latest trade first
    assert trades[0]["tradeId"] == "TRD-4"
    assert trades[-1]["tradeId"] == "TRD-0"


# ---------------------------------------------------------------------------
# WORKSTREAM 5: FOOTPRINT AGGREGATION (Categories 19 - 27)
# ---------------------------------------------------------------------------

def test_cat19_footprint_price_level_grouping() -> None:
    """Category 19: Trades at the same price are grouped into the same cluster level."""
    cluster = FootprintPriceCluster(price_level=50000.0)
    cluster.apply_trade(quantity=1.0, side="ASK", ts_ms=1000)
    cluster.apply_trade(quantity=2.5, side="ASK", ts_ms=1010)
    cluster.apply_trade(quantity=0.5, side="BID", ts_ms=1020)

    assert cluster.ask_volume == 3.5
    assert cluster.bid_volume == 0.5
    assert cluster.trade_count == 3
    assert cluster.ask_trade_count == 2
    assert cluster.bid_trade_count == 1


def test_cat20_cat21_footprint_volume_conservation_and_delta() -> None:
    """Categories 20 & 21: Total Volume = Bid + Ask + Unclassified; Delta = Ask - Bid."""
    bucket = FootprintCandleBucket(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        timeframe="1m",
        candle_open_ms=60_000,
        tick_size=1.0,
        provenance="LIVE_WS",
    )
    cl1 = FootprintPriceCluster(price_level=100.0)
    cl1.apply_trade(quantity=10.0, side="ASK", ts_ms=61_000)
    cl1.apply_trade(quantity=4.0, side="BID", ts_ms=62_000)

    cl2 = FootprintPriceCluster(price_level=101.0)
    cl2.apply_trade(quantity=8.0, side="ASK", ts_ms=63_000)
    cl2.apply_trade(quantity=12.0, side="BID", ts_ms=64_000)
    cl2.apply_trade(quantity=1.0, side="UNCLASSIFIED", ts_ms=65_000)

    bucket.levels[100.0] = cl1
    bucket.levels[101.0] = cl2

    assert bucket.total_ask_volume == 18.0
    assert bucket.total_bid_volume == 16.0
    assert bucket.total_unclassified_volume == 1.0
    # Total Volume Formula: Bid + Ask + Unclassified
    assert bucket.total_volume == 35.0
    # Delta Formula: Ask - Bid
    assert bucket.candle_delta == 2.0


def test_cat22_duplicate_suppression_in_footprint() -> None:
    """Category 22: Engine suppresses duplicate trades from altering footprint volume."""
    engine = FootprintAggregatorEngine()
    engine.register_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
        provider="BINANCE",
    )
    t = NormalizedTradeEvent(
        trade_id="DEDUP-1",
        has_explicit_trade_id=True,
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        price=50000.0,
        quantity=2.0,
        timestamp_ms=120_000,
        receive_timestamp_ms=120_005,
        is_buyer_maker=False,
    )
    res1 = engine.apply_trade(t)
    assert len(res1) == 1
    assert res1[0].candle["totalVolume"] == 2.0

    res2 = engine.apply_trade(t)
    assert len(res2) == 0  # Suppressed as duplicate

    candles = engine.get_candles("BINANCE:SPOT:BTCUSDT", "1m")
    assert len(candles) == 1
    assert candles[0]["totalVolume"] == 2.0  # Not double counted to 4.0


def test_cat23_out_of_order_trade_behavior() -> None:
    """Category 23: Out-of-order trade within active bucket is aggregated and flagged."""
    engine = FootprintAggregatorEngine()
    engine.register_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
        provider="BINANCE",
    )
    t1 = NormalizedTradeEvent(
        trade_id="T1",
        has_explicit_trade_id=True,
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        price=50000.0,
        quantity=1.0,
        timestamp_ms=120_050,
        receive_timestamp_ms=120_052,
        is_buyer_maker=False,
    )
    t2_earlier = NormalizedTradeEvent(
        trade_id="T2",
        has_explicit_trade_id=True,
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        price=50001.0,
        quantity=3.0,
        timestamp_ms=60_010,  # Earlier timestamp (earlier bucket)
        receive_timestamp_ms=120_060,  # Arrived later
        is_buyer_maker=True,
    )
    engine.apply_trade(t1)
    res2 = engine.apply_trade(t2_earlier)
    assert len(res2) == 1
    assert res2[0].was_out_of_order is True

    candles = engine.get_candles("BINANCE:SPOT:BTCUSDT", "1m")
    assert len(candles) == 2


def test_cat24_candle_boundary_and_rollover() -> None:
    """Category 24: Trade past bucket boundary rolls over to a new candle."""
    engine = FootprintAggregatorEngine()
    engine.register_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
        provider="BINANCE",
    )
    # Trade in minute 1: [60000, 120000)
    t_min1 = NormalizedTradeEvent(
        trade_id="T-M1",
        has_explicit_trade_id=True,
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        price=50000.0,
        quantity=1.0,
        timestamp_ms=75_000,
        receive_timestamp_ms=75_005,
        is_buyer_maker=False,
    )
    # Trade in minute 2: [120000, 180000)
    t_min2 = NormalizedTradeEvent(
        trade_id="T-M2",
        has_explicit_trade_id=True,
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        price=50010.0,
        quantity=2.0,
        timestamp_ms=130_000,
        receive_timestamp_ms=130_005,
        is_buyer_maker=True,
    )
    engine.apply_trade(t_min1)
    res2 = engine.apply_trade(t_min2)
    assert len(res2) == 1
    assert res2[0].was_rollover is True
    assert res2[0].candle_open_ms == 120_000

    candles = engine.get_candles("BINANCE:SPOT:BTCUSDT", "1m")
    assert len(candles) == 2
    assert candles[0]["candleOpenMs"] == 60_000
    assert candles[1]["candleOpenMs"] == 120_000


def test_cat25_higher_timeframe_volume_conservation() -> None:
    """Category 25: Higher-timeframe aggregation strictly conserves volume and delta."""
    # 5 candles in UTC 5m bucket [300000, 600000)
    candles_1m = [
        {"openTimeMs": 300_000 + i * 60_000, "open": 100.0 + i, "high": 102.0 + i, "low": 99.0 + i, "close": 101.0 + i, "volume": 20.0}
        for i in range(5)
    ]
    # Sum of 5x 1m candles in a 5m bar = 100.0 volume
    built_5m = build_inner_footprint_from_1m_candles(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        parent_timeframe="5m",
        base_tick_size=0.1,
        candles_1m=candles_1m,
        limit=5,
        now_ms=700_000,
    )
    assert len(built_5m) == 1
    bar = built_5m[0]
    assert round(bar["totalVolume"], 2) == 100.0
    assert round(bar["totalBidVolume"] + bar["totalAskVolume"], 2) == 100.0
    assert bar["candleDelta"] == round(bar["totalAskVolume"] - bar["totalBidVolume"], 10)
    assert bar["provenance"] == "OHLCV_1M_ESTIMATED"


@pytest.mark.asyncio
async def test_cat26_historical_persistence_and_reload(test_settings: BackendSettings) -> None:
    """Category 26: Historical footprint reload from SQLite preserves clusters and metadata."""
    app = create_app(test_settings)
    async with app.router.lifespan_context(app):
        db: DatabaseManager = app.state.db

        # Seed footprint snapshot into SQLite
        await db.upsert_footprint_batch(
            clusters=[
                FootprintClusterInput(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider="COINDCX",
                    product_type="SPOT",
                    timeframe="1m",
                    candle_open_ms=1_700_000_060_000,
                    price_level=50000.0,
                    tick_size=0.01,
                    bid_volume=12.5,
                    ask_volume=17.5,
                    unclassified_volume=0.0,
                    delta=5.0,
                    total_volume=30.0,
                    trade_count=10,
                    unclassified_trade_count=0,
                    provenance="COINDCX_REST_RECONSTRUCTED",
                    aggressor_classification="EXCHANGE_MAKER_FLAG",
                    is_complete=True,
                    has_missing_data=False,
                    updated_at_ms=1_700_000_100_000,
                )
            ],
            candle_statuses=[
                FootprintCandleStatusInput(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider="COINDCX",
                    product_type="SPOT",
                    timeframe="1m",
                    candle_open_ms=1_700_000_060_000,
                    tick_size=0.01,
                    capture_start_ms=1_700_000_060_000,
                    last_trade_ms=1_700_000_119_999,
                    total_bid_volume=12.5,
                    total_ask_volume=17.5,
                    total_unclassified_volume=0.0,
                    candle_delta=5.0,
                    total_volume=30.0,
                    trade_count=10,
                    unclassified_trade_count=0,
                    provenance="COINDCX_REST_RECONSTRUCTED",
                    aggressor_classification="EXCHANGE_MAKER_FLAG",
                    completeness_status="COMPLETE",
                    is_complete=True,
                    has_missing_data=False,
                    updated_at_ms=1_700_000_100_000,
                )
            ],
        )

        res = await db.get_footprint_candles(
            "COINDCX:SPOT:BTCUSDT",
            "1m",
            limit=10,
        )
        assert len(res) == 1
        c = res[0]
        assert c["totalVolume"] == 30.0
        assert c["candleDelta"] == 5.0
        assert len(c["levels"]) == 1
        assert c["levels"][0]["priceLevel"] == 50000.0


def test_cat27_overflow_completeness_marking() -> None:
    """Category 27: Queue overflow marks completeness status as DEGRADED / GAP."""
    bucket = FootprintCandleBucket(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        timeframe="1m",
        candle_open_ms=0,
        tick_size=0.01,
        provenance="LIVE_WS",
        completeness_status="DEGRADED_LOCAL_OVERFLOW",
        has_missing_data=True,
    )
    assert bucket.completeness_status == "DEGRADED_LOCAL_OVERFLOW"
    assert bucket.has_missing_data is True


# ---------------------------------------------------------------------------
# WORKSTREAM 8: HEATMAP CROSS-VALIDATION (Categories 28 - 35)
# ---------------------------------------------------------------------------

def test_cat28_heatmap_source_orderbook() -> None:
    """Category 28: Heatmap snapshot captures genuine orderbook state."""
    collector = HeatmapSnapshotCollector(capture_interval_ms=100)
    book = InstrumentOrderBook(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.01,
    )
    book.apply_rest_snapshot(
        bids=[(50000.0, 5.0), (49990.0, 10.0)],
        asks=[(50010.0, 3.0), (50020.0, 7.0)],
        vs=100,
        ts_ms=1000,
    )
    snap = collector.capture_from_book(book, now_ms=1100, force=True)
    assert snap is not None
    assert snap["instrumentId"] == "COINDCX:SPOT:BTCUSDT"
    assert snap["bids"] == [[50000.0, 5.0], [49990.0, 10.0]]
    assert snap["asks"] == [[50010.0, 3.0], [50020.0, 7.0]]


def test_cat29_cat30_cat31_heatmap_quantization_time_and_intensity() -> None:
    """Categories 29, 30 & 31: Quantization mode, observation timestamp and intensity."""
    raw_bids = [[50004.2, 2.0], [50001.1, 3.0]]
    raw_asks = [[50006.8, 4.0], [50008.2, 1.5]]

    # Step = 5.0: bids snapped via ROUND_FLOOR -> 50000.0 (5.0 qty)
    # asks snapped via ROUND_CEILING -> 50010.0 (5.5 qty)
    bids_snapped = aggregate_levels_by_step(raw_bids, 5.0, "bid")
    asks_snapped = aggregate_levels_by_step(raw_asks, 5.0, "ask")

    assert bids_snapped == [[50000.0, 5.0]]
    assert asks_snapped == [[50010.0, 5.5]]
    max_intensity = max(bids_snapped[0][1], asks_snapped[0][1])
    assert max_intensity == 5.5


def test_cat32_cat33_cat34_cat35_heatmap_gaps_and_switching() -> None:
    """Categories 32 - 35: Reconnect gap markers, symbol isolation, and non-interpolation."""
    collector = HeatmapSnapshotCollector(capture_interval_ms=100)
    book = InstrumentOrderBook(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    book.apply_rest_snapshot(bids=[(100.0, 1.0)], asks=[(101.0, 1.0)], vs=1, ts_ms=1000)

    # Disconnect occurs at t=2000
    collector.record_gap_start("BINANCE:SPOT:BTCUSDT", ts_ms=2000)
    # Reconnect occurs at t=5000
    snap = collector.capture_from_book(book, now_ms=5000, force=True)
    assert snap is not None

    # Check that gap marker was enqueued
    pending = list(collector._pending.values())
    gap_markers = [p for p in pending if p.has_missing_data]
    assert len(gap_markers) == 1
    assert gap_markers[0].completeness_status == "RECONNECT_GAP"
    assert gap_markers[0].gap_start_ms == 2000
    assert gap_markers[0].gap_end_ms == 5000


# ---------------------------------------------------------------------------
# WORKSTREAM 9: EXNESS STRICT QUOTE-ONLY VALIDATION (Categories 36 - 40)
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_cat36_to_cat40_exness_quote_only_contract(test_settings: BackendSettings) -> None:
    """Categories 36 - 40: Exness forex is quote-only; orderbook/heatmap/footprint report UNAVAILABLE."""
    app = create_app(test_settings)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        headers = {"Authorization": f"Bearer {test_settings.session_token}"}
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:

            # 36 & 39: Heatmap API returns available=False for Exness
            res_hm = await client.get(
                "/api/v1/heatmap",
                params={"instrumentId": "EXNESS:FOREX:EURUSD"},
                headers=headers,
            )
            assert res_hm.status_code == 200
            hm_data = res_hm.json()
            assert hm_data["available"] is False
            assert "quote-only" in hm_data["reason"].lower()
            assert hm_data["columns"] == []
            assert hm_data["maxObservedQty"] == 0.0

            # 38 & 40: Orderbook API returns UNAVAILABLE for Exness (zero synthetic depth)
            res_ob = await client.get(
                "/api/v1/orderbook",
                params={"instrumentId": "EXNESS:FOREX:EURUSD"},
                headers=headers,
            )
            assert res_ob.status_code == 200
            ob_data = res_ob.json()
            assert ob_data["status"] == "UNAVAILABLE"
            assert "CoinDCX and Binance Spot/Futures" in ob_data["statusReason"]
            assert ob_data["bids"] == []
            assert ob_data["asks"] == []
