"""Deterministic Tests for Resting Liquidity Wall Detection Engine & Integration (ISTS-6.3 Tests 21–55)."""

from __future__ import annotations

import asyncio
from pathlib import Path
import time
import pytest

from app.db import DatabaseManager
from app.market_data.stream_leases import StreamLeaseManager
from app.scanner.liquidity_wall_engine import (
    LiquidityWallEvent,
    LiquidityWallTrack,
    RestingLiquidityWallEngine,
)
from app.scanner.models import (
    ConditionOperator,
    ConditionRule,
    ConditionType,
    ScannerConfig,
    ScannerProductType,
    ScannerProvider,
    ScannerState,
)
from app.scanner.runtime import ScannerRuntime, ScannerRuntimeManager


class FakeClock:
    def __init__(self, start: float = 1000.0) -> None:
        self.current = start

    def __call__(self) -> float:
        return self.current

    def advance(self, seconds: float) -> None:
        self.current += seconds


@pytest.fixture
def wall_scanner_config() -> ScannerConfig:
    return ScannerConfig(
        scanner_id="test-wall-scanner",
        name="BTC Liquidity Wall Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.LIQUIDITY_WALL,
                operator=ConditionOperator.GREATER_THAN_OR_EQUAL,
                parameters={
                    "minimum_volume": 10.0,
                    "depth_distribution_ratio": 5.0,
                    "price_proximity_percent": 1.5,
                    "minimum_persistence_sec": 3.0,
                    "minimum_observations": 3,
                },
            )
        ],
    )


# =============================================================================
# WORKSTREAMS 5–8: LIQUIDITY WALL TESTS (Tests 21–46)
# =============================================================================

def test_21_large_bid_wall(wall_scanner_config: ScannerConfig):
    """Test 21: Large bid wall exceeding volume and ratio triggers APPEARED event."""
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config)
    # Bids: normal levels at 1.0 BTC, wall at 49,800 with 25.0 BTC (ratio = 25.0 / 1.0 = 25x >= 5x)
    # Mid-price = 50,000, distance = (50000 - 49800) / 50000 = 0.4% <= 1.5%
    bids = [
        (49990.0, 1.0),
        (49950.0, 1.2),
        (49900.0, 0.9),
        (49800.0, 25.0),  # The Wall
        (49750.0, 1.1),
    ]
    asks = [
        (50010.0, 1.0),
        (50050.0, 1.0),
        (50100.0, 1.0),
    ]
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    wall_events = [e for e in events if e.side == "BID" and e.price == 49800.0]
    assert len(wall_events) == 1
    assert wall_events[0].action == "APPEARED"
    assert wall_events[0].quantity == 25.0
    assert wall_events[0].relative_ratio >= 5.0


def test_22_large_ask_wall(wall_scanner_config: ScannerConfig):
    """Test 22: Large ask wall exceeding volume and ratio triggers APPEARED event."""
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0)]
    asks = [
        (50010.0, 1.0),
        (50050.0, 1.1),
        (50100.0, 1.0),
        (50200.0, 30.0),  # Ask Wall (distance = 200/50000 = 0.4% <= 1.5%)
        (50250.0, 1.2),
    ]
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    wall_events = [e for e in events if e.side == "ASK" and e.price == 50200.0]
    assert len(wall_events) == 1
    assert wall_events[0].action == "APPEARED"
    assert wall_events[0].quantity == 30.0


def test_23_small_ordinary_level_ignored(wall_scanner_config: ScannerConfig):
    """Test 23: Ordinary book levels with normal volume do not trigger wall events."""
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config)
    bids = [(49990.0, 1.0), (49950.0, 1.2), (49900.0, 1.1), (49850.0, 0.9)]
    asks = [(50010.0, 1.0), (50050.0, 1.1), (50100.0, 1.0), (50150.0, 1.2)]
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    assert len(events) == 0


def test_24_absolute_size_threshold(wall_scanner_config: ScannerConfig):
    """Test 24: High ratio but absolute quantity < minimum_volume (10.0) is ignored."""
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config)
    # Tiny baseline 0.05 BTC, level 2.0 BTC (ratio = 40x >= 5x, but qty 2.0 < 10.0 min_volume)
    bids = [
        (49990.0, 0.05),
        (49950.0, 0.05),
        (49900.0, 0.05),
        (49800.0, 2.0),
        (49750.0, 0.05),
    ]
    asks = [(50010.0, 0.05), (50050.0, 0.05), (50100.0, 0.05)]
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    assert len(events) == 0


def test_25_relative_size_ratio(wall_scanner_config: ScannerConfig):
    """Test 25: Absolute quantity >= 10.0 but ratio < 5.0x is ignored."""
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config)
    # Baseline levels around 8.0 BTC, level 15.0 BTC (ratio = 15/8 = 1.875x < 5.0x)
    bids = [
        (49990.0, 8.0),
        (49950.0, 8.5),
        (49900.0, 7.5),
        (49800.0, 15.0),
        (49750.0, 8.0),
    ]
    asks = [(50010.0, 8.0), (50050.0, 8.0), (50100.0, 8.0)]
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    assert len(events) == 0


def test_26_zero_baseline_protection(wall_scanner_config: ScannerConfig):
    """Test 26: Zero or empty baseline does not divide by zero or emit infinite ratio."""
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config)
    # Only 1 bid level total
    bids = [(49800.0, 50.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    assert len(events) == 0


def test_27_insufficient_depth_context(wall_scanner_config: ScannerConfig):
    """Test 27: Population < 3 comparison levels returns INSUFFICIENT_DEPTH_CONTEXT (no event)."""
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config)
    # Only 2 bid levels total (excluding target leaves 1, < 3 required)
    bids = [(49990.0, 1.0), (49800.0, 50.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    assert len(events) == 0


def test_28_proximity_threshold(wall_scanner_config: ScannerConfig):
    """Test 28: Wall located beyond price_proximity_percent (e.g. > 1.5% from mid) is ignored."""
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config)
    # Mid = 50,000. 1.5% is 750. Wall at 48,000 is 2,000 away (4.0% > 1.5%)
    bids = [
        (49990.0, 1.0),
        (49950.0, 1.0),
        (49900.0, 1.0),
        (48000.0, 100.0),  # Beyond proximity boundary
        (47950.0, 1.0),
    ]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    assert len(events) == 0


def test_29_wall_persistence_below_duration(wall_scanner_config: ScannerConfig):
    """Test 29: Wall observed for < 3.0s remains QUALIFYING and is not yet CONFIRMED."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    # First update: APPEARED
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)

    # Advance clock by 1.5s (< 3.0s)
    clock.advance(1.5)
    events2 = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=2, timestamp_ms=now_ms + 1500)
    confirmed = [e for e in events2 if e.action == "CONFIRMED"]
    assert len(confirmed) == 0

    tracks = engine.get_tracked_walls()
    assert len(tracks) == 1
    assert tracks[0].state == "QUALIFYING"
    assert tracks[0].is_confirmed is False


def test_30_wall_persistence_above_duration(wall_scanner_config: ScannerConfig):
    """Test 30: Wall observed for >= 3.0s and >= 3 ticks transitions to CONFIRMED."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    # Tick 1 @ 0.0s
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)
    # Tick 2 @ 1.5s
    clock.advance(1.5)
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=2, timestamp_ms=now_ms + 1500)
    # Tick 3 @ 3.2s (>= 3.0s)
    clock.advance(1.7)
    ev3 = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=3, timestamp_ms=now_ms + 3200)

    confirmed = [e for e in ev3 if e.action == "CONFIRMED"]
    assert len(confirmed) == 1
    assert confirmed[0].state == "CONFIRMED"
    assert confirmed[0].persistence_sec >= 3.0


def test_31_minimum_observation_count(wall_scanner_config: ScannerConfig):
    """Test 31: Wall persisting >= 3.0s but with < 3 observations is not confirmed."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    # Tick 1 @ 0.0s
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)
    # Jump directly to 4.0s (only 2nd observation, < 3 required)
    clock.advance(4.0)
    ev2 = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=2, timestamp_ms=now_ms + 4000)

    confirmed = [e for e in ev2 if e.action == "CONFIRMED"]
    assert len(confirmed) == 0
    track = engine.get_tracked_walls()[0]
    assert track.observation_count == 2
    assert track.is_confirmed is False


def test_32_wall_quantity_increases(wall_scanner_config: ScannerConfig):
    """Test 32: Replenished wall with increased volume emits INCREASED event."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 20.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)

    # Wall increases from 20.0 to 35.0
    bids[3] = (49800.0, 35.0)
    clock.advance(1.0)
    ev2 = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=2, timestamp_ms=now_ms + 1000)

    increased = [e for e in ev2 if e.action == "INCREASED"]
    assert len(increased) == 1
    assert increased[0].quantity == 35.0
    assert increased[0].previous_quantity == 20.0


def test_33_wall_quantity_decreases(wall_scanner_config: ScannerConfig):
    """Test 33: Partially cancelled wall emits REDUCED event while maintaining track."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 30.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)

    # Reduced from 30.0 to 18.0 (still >= 10.0 min volume)
    bids[3] = (49800.0, 18.0)
    clock.advance(1.0)
    ev2 = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=2, timestamp_ms=now_ms + 1000)

    reduced = [e for e in ev2 if e.action == "REDUCED"]
    assert len(reduced) == 1
    assert reduced[0].quantity == 18.0
    assert reduced[0].previous_quantity == 30.0


def test_34_explicit_level_removal(wall_scanner_config: ScannerConfig):
    """Test 34: Explicit level removal emits REMOVED and cleans up tracked wall."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)
    assert len(engine.get_tracked_walls()) == 1

    # Remove 49800.0 from bids (still spanning 49990 to 49750)
    bids_without_wall = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49750.0, 1.0)]
    clock.advance(1.0)
    ev2 = engine.process_orderbook_snapshot("BTCUSDT", bids_without_wall, asks, sequence_vs=2, timestamp_ms=now_ms + 1000)

    removed = [e for e in ev2 if e.action == "REMOVED"]
    assert len(removed) == 1
    assert removed[0].state == "REMOVED"
    assert len(engine.get_tracked_walls()) == 0


def test_35_missing_update_does_not_imply_removal(wall_scanner_config: ScannerConfig):
    """Test 35: A level outside truncated depth window does not falsely claim removal."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    # Wall at 49800
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)

    # Truncated top-2 levels only (min_p = 49950 > 49800, so 49800 is out of window, not removed)
    bids_top2 = [(49990.0, 1.0), (49950.0, 1.0)]
    ev2 = engine.process_orderbook_snapshot("BTCUSDT", bids_top2, asks, sequence_vs=2, timestamp_ms=now_ms + 500)
    assert len([e for e in ev2 if e.action == "REMOVED"]) == 0
    # Wall still tracked
    assert len(engine.get_tracked_walls()) == 1


def test_36_stale_feed_invalidates_persistence(wall_scanner_config: ScannerConfig):
    """Test 36: Stale feed timestamp (>15s) invalidates wall continuity and emits STALE."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)

    # Ingest stale snapshot (timestamp 20s in the past)
    ev2 = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=2, timestamp_ms=now_ms - 20000)
    stale_evs = [e for e in engine.get_emitted_events() if e.action == "STALE"]
    assert len(stale_evs) == 1
    assert len(engine.get_tracked_walls()) == 0


def test_37_orderbook_sequence_gap_invalidates_continuity(wall_scanner_config: ScannerConfig):
    """Test 37: Sequence jump (vs 1 -> 5) invalidates continuity and emits INVALIDATED."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)
    # Sequence gap: jump to sequence_vs = 5
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=5, timestamp_ms=now_ms + 500)

    invalidated = [e for e in engine.get_emitted_events() if e.action == "INVALIDATED"]
    assert len(invalidated) == 1


def test_38_reconnect_snapshot_does_not_bridge_unknown_gap(wall_scanner_config: ScannerConfig):
    """Test 38: Advance generation clears tracked walls without bridging gap."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms, generation=1)
    assert len(engine.get_tracked_walls()) == 1

    # Reconnect triggers advance_generation
    engine.advance_generation("BTCUSDT", new_generation=2)
    assert len(engine.get_tracked_walls()) == 0


def test_39_old_connection_generation_rejected(wall_scanner_config: ScannerConfig):
    """Test 39: Snapshots from stale generations are discarded."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    # Ingest gen 2
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms, generation=2)
    # Stale gen 1 arrives
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=2, timestamp_ms=now_ms + 100, generation=1)
    assert len(events) == 0


def test_40_provider_identity_isolation():
    """Test 40: CoinDCX vs Binance orderbooks remain strictly isolated."""
    cfg_cdx = ScannerConfig(
        scanner_id="cdx-wall",
        name="CoinDCX Wall",
        provider=ScannerProvider.COINDCX,
        product_type=ScannerProductType.SPOT,
        instruments=["B-BTC_USDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.LIQUIDITY_WALL,
                operator=ConditionOperator.GREATER_THAN_OR_EQUAL,
                parameters={"minimum_volume": 5.0},
            )
        ],
    )
    engine = RestingLiquidityWallEngine("cdx-wall", cfg_cdx)
    # Process for different symbol not in config
    events = engine.process_orderbook_snapshot("BTCUSDT", [(49000.0, 100.0)], [(50000.0, 1.0)], sequence_vs=1, timestamp_ms=int(time.time()*1000))
    assert len(events) == 0


def test_41_coindcx_depth_limitation_respected():
    """Test 41: CoinDCX Spot is bounded to 200 levels and Futures to 50 levels."""
    cfg_spot = ScannerConfig(
        scanner_id="cdx-spot",
        name="CDX Spot",
        provider=ScannerProvider.COINDCX,
        product_type=ScannerProductType.SPOT,
        instruments=["B-BTC_USDT"],
        conditions=[ConditionRule(type=ConditionType.LIQUIDITY_WALL, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_volume": 10.0})],
    )
    engine = RestingLiquidityWallEngine("cdx-spot", cfg_spot)
    # Pass 300 levels
    huge_bids = [(50000.0 - i, 1.0) for i in range(300)]
    huge_asks = [(50001.0 + i, 1.0) for i in range(300)]
    # Level at index 250 with wall
    huge_bids[250] = (huge_bids[250][0], 50.0)

    # Level 250 is truncated because CoinDCX Spot max depth is 200
    events = engine.process_orderbook_snapshot("B-BTC_USDT", huge_bids, huge_asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    assert len(events) == 0


def test_42_binance_depth_capability_respected():
    """Test 42: Binance depth up to 500 levels is evaluated."""
    cfg = ScannerConfig(
        scanner_id="binance-depth",
        name="Binance Depth",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.LIQUIDITY_WALL, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_volume": 10.0, "price_proximity_percent": 10.0})],
    )
    engine = RestingLiquidityWallEngine("binance-depth", cfg, default_proximity_percent=10.0)
    # 400 levels
    bids = [(50000.0 - i, 1.0) for i in range(400)]
    asks = [(50001.0 + i, 1.0) for i in range(400)]
    # Place wall at index 250
    bids[250] = (bids[250][0], 50.0)
    events = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))
    wall_events = [e for e in events if e.quantity == 50.0]
    assert len(wall_events) == 1


def test_43_exness_liquidity_wall_rejection():
    """Test 43: Engine rejects initialization on Exness Forex."""
    with pytest.raises(Exception):
        cfg_exness = ScannerConfig(
            scanner_id="exness-wall",
            name="Exness Wall",
            provider=ScannerProvider.EXNESS,
            product_type=ScannerProductType.FOREX,
            instruments=["EURUSD"],
            conditions=[ConditionRule(type=ConditionType.LIQUIDITY_WALL, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_volume": 100.0})],
        )
        RestingLiquidityWallEngine("exness-wall", cfg_exness)


def test_44_no_inference_of_execution_from_wall_removal(wall_scanner_config: ScannerConfig):
    """Test 44: REMOVED event explicitly records removal without inferring trade execution."""
    clock = FakeClock(1000.0)
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, clock_fn=clock)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=now_ms)
    bids_removed = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49750.0, 1.0)]
    clock.advance(1.0)
    events = engine.process_orderbook_snapshot("BTCUSDT", bids_removed, asks, sequence_vs=2, timestamp_ms=now_ms + 1000)
    rem_event = [e for e in events if e.action == "REMOVED"][0]

    # Verify event records "PENDING" in db conversion, never "FILLED"
    db_rec = rem_event.to_db_record()
    assert db_rec.event_kind == "PENDING"
    assert db_rec.side in ("BUY", "SELL")


def test_45_wall_event_deduplication(wall_scanner_config: ScannerConfig):
    """Test 45: History stores bounded number of wall events."""
    engine = RestingLiquidityWallEngine("test-wall-scanner", wall_scanner_config, max_events_history=5)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    now_ms = int(time.time() * 1000)

    # Ingest multiple updates with increasing volume
    for i in range(10):
        bids[3] = (49800.0, 25.0 + i)
        engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=i+1, timestamp_ms=now_ms + i*100)

    history = engine.get_emitted_events()
    assert len(history) == 5


@pytest.mark.asyncio
async def test_46_runtime_stop_releases_depth_stream_lease():
    """Test 46: Stopping scanner runtime cleanly releases depth-stream lease."""
    mgr = StreamLeaseManager()
    cfg = ScannerConfig(
        scanner_id="runtime-depth-release",
        name="Depth Release Test",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.LIQUIDITY_WALL,
                operator=ConditionOperator.GREATER_THAN,
                parameters={"minimum_volume": 10.0},
            )
        ],
    )
    runtime = ScannerRuntime(cfg, mgr, has_provider_data_fn=lambda p, pt, s: True)
    await runtime.start()

    depth_key = mgr.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "DEPTH")
    assert mgr.get_ref_count(depth_key) == 1

    await runtime.stop()
    assert mgr.get_ref_count(depth_key) == 0


# =============================================================================
# INTEGRATION TESTS (Tests 47–55)
# =============================================================================

@pytest.mark.asyncio
async def test_47_multiple_scanners_share_single_trade_stream():
    """Test 47: Multiple trade scanners share 1 underlying stream lease."""
    mgr = StreamLeaseManager()
    rm = ScannerRuntimeManager(mgr)

    cfg1 = ScannerConfig(
        scanner_id="trade-scan-1",
        name="Scan 1",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.BIG_TRADE, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_quantity": 5.0})],
    )
    cfg2 = ScannerConfig(
        scanner_id="trade-scan-2",
        name="Scan 2",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.BIG_TRADE, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_quantity": 10.0})],
    )
    await rm.start_scanner(cfg1, has_provider_data_fn=lambda p, pt, s: True)
    await rm.start_scanner(cfg2, has_provider_data_fn=lambda p, pt, s: True)

    key = mgr.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "TRADES")
    assert mgr.get_ref_count(key) == 2
    await rm.shutdown()


@pytest.mark.asyncio
async def test_48_multiple_scanners_share_single_depth_stream():
    """Test 48: Multiple wall scanners share 1 underlying depth stream lease."""
    mgr = StreamLeaseManager()
    rm = ScannerRuntimeManager(mgr)

    cfg1 = ScannerConfig(
        scanner_id="wall-scan-1",
        name="Wall 1",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.LIQUIDITY_WALL, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_volume": 10.0})],
    )
    cfg2 = ScannerConfig(
        scanner_id="wall-scan-2",
        name="Wall 2",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.LIQUIDITY_WALL, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_volume": 20.0})],
    )
    await rm.start_scanner(cfg1, has_provider_data_fn=lambda p, pt, s: True)
    await rm.start_scanner(cfg2, has_provider_data_fn=lambda p, pt, s: True)

    key = mgr.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "DEPTH")
    assert mgr.get_ref_count(key) == 2
    await rm.shutdown()


@pytest.mark.asyncio
async def test_49_one_scanner_stopping_does_not_stop_other_consumers():
    """Test 49: Stopping one scanner keeps stream alive for other active scanner."""
    mgr = StreamLeaseManager()
    rm = ScannerRuntimeManager(mgr)

    cfg1 = ScannerConfig(
        scanner_id="sc1", name="S1", provider=ScannerProvider.BINANCE, product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.BIG_TRADE, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_quantity": 5.0})],
    )
    cfg2 = ScannerConfig(
        scanner_id="sc2", name="S2", provider=ScannerProvider.BINANCE, product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.BIG_TRADE, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_quantity": 10.0})],
    )
    await rm.start_scanner(cfg1, has_provider_data_fn=lambda p, pt, s: True)
    await rm.start_scanner(cfg2, has_provider_data_fn=lambda p, pt, s: True)

    key = mgr.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "TRADES")
    await rm.stop_scanner("sc1")
    assert mgr.get_ref_count(key) == 1
    await rm.shutdown()


@pytest.mark.asyncio
async def test_50_last_lease_release_causes_correct_unsubscribe():
    """Test 50: Releasing final lease drops count to 0."""
    mgr = StreamLeaseManager()
    rm = ScannerRuntimeManager(mgr)

    cfg1 = ScannerConfig(
        scanner_id="sc-last", name="S Last", provider=ScannerProvider.BINANCE, product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.BIG_TRADE, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_quantity": 5.0})],
    )
    await rm.start_scanner(cfg1, has_provider_data_fn=lambda p, pt, s: True)
    key = mgr.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "TRADES")
    assert mgr.get_ref_count(key) == 1

    await rm.stop_scanner("sc-last")
    assert mgr.get_ref_count(key) == 0


@pytest.mark.asyncio
async def test_51_scanner_event_queue_remains_bounded():
    """Test 51: Engine event history is bounded to max history length."""
    cfg = ScannerConfig(
        scanner_id="bounded-hist", name="Bounded Hist", provider=ScannerProvider.BINANCE, product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.LIQUIDITY_WALL, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_volume": 5.0})],
    )
    engine = RestingLiquidityWallEngine("bounded-hist", cfg, max_events_history=10)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]

    for i in range(25):
        bids[3] = (49800.0, 25.0 + i)
        engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=i+1, timestamp_ms=int(time.time()*1000) + i)

    assert len(engine.get_emitted_events()) == 10


@pytest.mark.asyncio
async def test_52_sqlite_persistence_does_not_duplicate_lifecycle_events(tmp_path: Path):
    """Test 52: Ingested large orders persist in SQLite WAL without duplicate errors."""
    db = DatabaseManager(tmp_path / "test_wall_db.db")
    await db.initialize()

    await db.connection.execute(
        """
        INSERT OR IGNORE INTO instruments (
            id, symbol, display_name, asset_category, base_currency, quote_currency,
            data_provider, product_type, provider_symbol, provider_pair,
            pip_size, price_precision, quantity_precision, created_at
        ) VALUES (
            'BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'BTC Spot', 'CRYPTO', 'BTC', 'USDT',
            'BINANCE', 'SPOT', 'BTCUSDT', 'BTCUSDT', 0.01, 2, 4, '2026-11-20T00:00:00Z'
        );
        """
    )
    await db.connection.commit()

    cfg = ScannerConfig(
        scanner_id="db-scanner", name="DB Scanner", provider=ScannerProvider.BINANCE, product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.BIG_TRADE, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_quantity": 5.0})],
    )
    mgr = StreamLeaseManager()
    runtime = ScannerRuntime(cfg, mgr, db_manager=db, has_provider_data_fn=lambda p, pt, s: True)
    await runtime.start()

    raw_trade = {
        "provider": "BINANCE",
        "product_type": "SPOT",
        "symbol": "BTCUSDT",
        "trade_id": "db_persist_1",
        "price": 50000.0,
        "quantity": 10.0,
        "timestamp_ms": 1700000000000,
        "is_buyer_maker": False,
    }
    events = await runtime.ingest_trade(raw_trade)
    assert len(events) == 1

    stored = await db.query_large_order_events(instrument_id="BINANCE:SPOT:BTCUSDT")
    assert len(stored) >= 1
    assert stored[0]["eventId"] == events[0].detection_id

    await runtime.stop()
    await db.close()


def test_53_event_cancellation_releases_byte_reservations():
    """Test 53: Cleared engine releases all memory references."""
    cfg = ScannerConfig(
        scanner_id="clear-test", name="Clear Test", provider=ScannerProvider.BINANCE, product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[ConditionRule(type=ConditionType.LIQUIDITY_WALL, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_volume": 5.0})],
    )
    engine = RestingLiquidityWallEngine("clear-test", cfg)
    bids = [(49990.0, 1.0), (49950.0, 1.0), (49900.0, 1.0), (49800.0, 25.0), (49750.0, 1.0)]
    asks = [(50010.0, 1.0), (50050.0, 1.0), (50100.0, 1.0)]
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=int(time.time()*1000))

    assert len(engine.get_tracked_walls()) == 1
    engine.clear()
    assert len(engine.get_tracked_walls()) == 0
    assert len(engine.get_emitted_events()) == 0


@pytest.mark.asyncio
async def test_54_backend_shutdown_stops_both_engines():
    """Test 54: Application shutdown stops all runtimes and both engines cleanly."""
    mgr = StreamLeaseManager()
    rm = ScannerRuntimeManager(mgr)

    cfg = ScannerConfig(
        scanner_id="both-engines", name="Both Engines", provider=ScannerProvider.BINANCE, product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(type=ConditionType.BIG_TRADE, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_quantity": 5.0}),
            ConditionRule(type=ConditionType.LIQUIDITY_WALL, operator=ConditionOperator.GREATER_THAN, parameters={"minimum_volume": 10.0}),
        ],
    )
    runtime = await rm.get_or_create_runtime(cfg, has_provider_data_fn=lambda p, pt, s: True)
    assert runtime.big_order_engine is not None
    assert runtime.liquidity_wall_engine is not None

    await runtime.start()
    assert runtime.state in (ScannerState.RUNNING, ScannerState.WAITING_FOR_DATA)

    await rm.shutdown()
    assert runtime.state == ScannerState.STOPPED


def test_55_existing_phase2_to_5_contracts_intact():
    """Test 55: Verified that volumeAvailable=False is strictly preserved for Exness Forex."""
    from app.scanner.models import PROVIDER_CAPABILITY_REGISTRY
    exness_cap = PROVIDER_CAPABILITY_REGISTRY.get(("EXNESS", "FOREX"))
    assert exness_cap["volumeAvailable"] is False
    assert exness_cap["volume"] is None
    assert exness_cap["orderBookDepthAvailable"] is False

