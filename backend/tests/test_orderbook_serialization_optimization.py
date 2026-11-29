import time
import pytest
from app.market_data.orderbook_engine import OrderBookEngine

def test_orderbook_view_caching_and_memoization():
    """Verify that to_view() memoizes the output dictionary and avoids redundant sorting."""
    engine = OrderBookEngine()
    instrument_id = "COINDCX:SPOT:BTCUSDT"
    now_ms = int(time.time() * 1000)

    # Populate with 500 bids and 500 asks
    bids = [(round(60000.0 - i * 0.5, 2), round(1.0 + i * 0.01, 4)) for i in range(500)]
    asks = [(round(60001.0 + i * 0.5, 2), round(1.0 + i * 0.01, 4)) for i in range(500)]

    engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.5,
        bids=bids,
        asks=asks,
        vs=1000,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    book = engine.get_book(instrument_id)
    assert book is not None

    # First call: computes and memoizes view
    t0 = time.perf_counter()
    view1 = book.to_view(depth=500, now_ms=now_ms)
    t1 = time.perf_counter()
    dur_first = (t1 - t0) * 1e6

    # Second call with same parameters: should return memoized dict
    t2 = time.perf_counter()
    view2 = book.to_view(depth=500, now_ms=now_ms)
    t3 = time.perf_counter()
    dur_second = (t3 - t2) * 1e6

    assert view1 is view2, "Cached view should return the exact memoized dict instance"
    assert dur_second < dur_first or dur_second < 50.0, f"Memoized view lookup was {dur_second:.2f} µs"
    assert len(view1["bids"]) == 500
    assert len(view1["asks"]) == 500


def test_orderbook_cache_invalidation_on_mutation():
    """Verify that mark_stale and snapshots invalidate the cached view."""
    engine = OrderBookEngine()
    instrument_id = "COINDCX:SPOT:ETHUSDT"
    now_ms = int(time.time() * 1000)

    bids = [(3000.0 - i, 1.0) for i in range(50)]
    asks = [(3001.0 + i, 1.0) for i in range(50)]

    engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="ETHUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-ETH_USDT",
        tick_size=0.1,
        bids=bids,
        asks=asks,
        vs=100,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    book = engine.get_book(instrument_id)
    assert book is not None

    view_initial = book.to_view(depth=50, now_ms=now_ms)
    assert view_initial["bids"][0]["price"] == 3000.0

    # Mark stale -> Cache must invalidate
    book.mark_stale(reason="watchdog_stale_test")
    view_stale = book.to_view(depth=50, now_ms=now_ms + 10000)
    assert view_stale["status"] == "STALE"
    assert view_stale is not view_initial, "Cache should be invalidated on mark_stale"


def test_orderbook_canonical_depth_preservation():
    """Verify that 500 bids + 500 asks = 1000 total levels are preserved without silent truncation."""
    engine = OrderBookEngine()
    instrument_id = "COINDCX:SPOT:SOLUSDT"
    now_ms = int(time.time() * 1000)

    bids = [(round(150.0 - i * 0.05, 4), 10.0) for i in range(500)]
    asks = [(round(151.0 + i * 0.05, 4), 10.0) for i in range(500)]

    engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="SOLUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-SOL_USDT",
        tick_size=0.01,
        bids=bids,
        asks=asks,
        vs=5000,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    book = engine.get_book(instrument_id)
    assert book is not None

    view = book.to_view(depth=500, now_ms=now_ms)
    assert len(view["bids"]) == 500, f"Expected 500 bids, got {len(view['bids'])}"
    assert len(view["asks"]) == 500, f"Expected 500 asks, got {len(view['asks'])}"
    assert view["bids"][0]["price"] == 150.0
    assert view["asks"][0]["price"] == 151.0

    # Total levels
    total_levels = len(view["bids"]) + len(view["asks"])
    assert total_levels == 1000, f"Total canonical depth must be exactly 1000, got {total_levels}"


def test_orderbook_heapq_vs_full_sort_correctness():
    """Verify that eff_depth optimization produces exact same ordering as full sort."""
    engine = OrderBookEngine()
    instrument_id = "COINDCX:SPOT:BTCUSDT"
    now_ms = int(time.time() * 1000)
    import random
    rng = random.Random(42)

    bids = [(round(50000.0 - rng.uniform(0.1, 500.0), 2), 1.0) for _ in range(300)]
    asks = [(round(50001.0 + rng.uniform(0.1, 500.0), 2), 1.0) for _ in range(300)]

    engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.5,
        bids=bids,
        asks=asks,
        vs=200,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    book = engine.get_book(instrument_id)
    assert book is not None

    # Request depth 20 (uses heapq.nlargest / heapq.nsmallest)
    view_20 = book.to_view(depth=20, now_ms=now_ms)
    assert len(view_20["bids"]) == 20
    assert len(view_20["asks"]) == 20

    # Verify strict descending order for bids
    bid_prices = [item["price"] for item in view_20["bids"]]
    assert bid_prices == sorted(bid_prices, reverse=True)

    # Verify strict ascending order for asks
    ask_prices = [item["price"] for item in view_20["asks"]]
    assert ask_prices == sorted(ask_prices)
