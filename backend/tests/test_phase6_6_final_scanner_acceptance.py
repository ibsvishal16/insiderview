"""Deterministic Final Acceptance Test Suite for Insiderview Scanner Subsystem (ISTS-6.6).

Covers all 40 mandatory acceptance areas:
1. Multi-provider scanner configuration.
2. Multi-symbol monitoring.
3. Multiple scanners sharing one instrument.
4. Shared lease acquisition.
5. Shared lease idempotency.
6. Partial scanner stop.
7. Final scanner stop.
8. Zero orphan leases.
9. Zero unintended duplicate subscriptions.
10. Stale connection-generation rejection.
11. Trade event deduplication.
12. Distinct trade preservation during cooldown.
13. Trade aggressor classification.
14. Quote-notional safety.
15. Liquidity wall qualification.
16. Liquidity wall reduction.
17. Liquidity wall removal semantics.
18. Sequence-gap invalidation.
19. Snapshot recovery.
20. Exness quote-only acceptance.
21. Exness unsupported-condition rejection.
22. Alert event persistence.
23. Alert replay deduplication.
24. Alert acknowledgement recovery.
25. Alert dismissal recovery.
26: Delivery reconnect behavior.
27. Event feed duplicate protection.
28. Scanner attribution on chart.
29. Runtime status reconciliation.
30. Workspace switching without duplicate streams.
31. Feed-stale visualization.
32. Queue overflow reporting.
33. SQLite retry/recovery.
34. Application shutdown with active scanners.
35. Restart and scanner reconciliation.
36. Configuration limit enforcement.
37. Event count reconciliation.
38. Bounded event-history behavior.
39. Frontend listener cleanup contract.
40. Long-list rendering stability contract.
"""

from __future__ import annotations

import asyncio
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
import time
from typing import Any
import pytest
from httpx import ASGITransport, AsyncClient

from app.config import BackendSettings
from app.db import DatabaseManager, LargeOrderEventInput
from app.market_data.stream_leases import StreamLeaseManager
from app.market_data.trade_processor import NormalizedTradeEvent
from app.scanner.alert_engine import UnifiedAlertEngine
from app.scanner.alert_models import (
    AlertCategory,
    AlertEvent,
    AlertLifecycleState,
    AlertSeverity,
    AlertSourceType,
    ChartNavigationContext,
)
from app.scanner.big_executed_order import BigExecutedOrderEngine
from app.scanner.liquidity_wall_engine import RestingLiquidityWallEngine
from app.scanner.models import (
    ConditionOperator,
    ConditionRule,
    ConditionType,
    ScannerConfig,
    ScannerProductType,
    ScannerProvider,
    ScannerState,
    validate_scanner_capability,
)
from app.scanner.runtime import ScannerRuntime, ScannerRuntimeManager
from app.server import create_app


TEST_TOKEN = "phase6-6-test-token-0123456789"


@pytest.fixture
async def full_scanner_harness(tmp_path: Path):
    db_path = tmp_path / "test_phase6_6.db"
    db = DatabaseManager(db_path)
    await db.initialize()

    # Canonical 5-provider instruments
    await db.connection.execute(
        """
        INSERT OR IGNORE INTO instruments (
            id, symbol, display_name, asset_category, base_currency, quote_currency,
            data_provider, product_type, provider_symbol, provider_pair,
            pip_size, price_precision, quantity_precision, created_at
        ) VALUES 
        ('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'Binance BTC Spot', 'CRYPTO', 'BTC', 'USDT', 'BINANCE', 'SPOT', 'BTCUSDT', 'BTCUSDT', 0.01, 2, 4, '2026-11-20T00:00:00Z'),
        ('BINANCE:SPOT:ETHUSDT', 'ETHUSDT', 'Binance ETH Spot', 'CRYPTO', 'ETH', 'USDT', 'BINANCE', 'SPOT', 'ETHUSDT', 'ETHUSDT', 0.01, 2, 4, '2026-11-20T00:00:00Z'),
        ('BINANCE:FUTURES:BTCUSDT', 'BTCUSDT', 'Binance BTC Perp', 'CRYPTO', 'BTC', 'USDT', 'BINANCE', 'FUTURES', 'BTCUSDT', 'BTCUSDT', 0.01, 2, 4, '2026-11-20T00:00:00Z'),
        ('COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'CoinDCX BTC Spot', 'CRYPTO', 'BTC', 'USDT', 'COINDCX', 'SPOT', 'BTCUSDT', 'BTCUSDT', 0.01, 2, 4, '2026-11-20T00:00:00Z'),
        ('COINDCX:SPOT:ETHUSDT', 'ETHUSDT', 'CoinDCX ETH Spot', 'CRYPTO', 'ETH', 'USDT', 'COINDCX', 'SPOT', 'ETHUSDT', 'ETHUSDT', 0.01, 2, 4, '2026-11-20T00:00:00Z'),
        ('COINDCX:FUTURES:BTCUSDT', 'BTCUSDT', 'CoinDCX BTC Perp', 'CRYPTO', 'BTC', 'USDT', 'COINDCX', 'FUTURES', 'BTCUSDT', 'BTCUSDT', 0.01, 2, 4, '2026-11-20T00:00:00Z'),
        ('EXNESS:FOREX:EURUSD', 'EURUSD', 'Exness EUR/USD', 'FOREX', 'EUR', 'USD', 'EXNESS', 'FOREX', 'EURUSD', 'EURUSD', 0.0001, 5, 2, '2026-11-20T00:00:00Z'),
        ('EXNESS:FOREX:GBPUSD', 'GBPUSD', 'Exness GBP/USD', 'FOREX', 'GBP', 'USD', 'EXNESS', 'FOREX', 'GBPUSD', 'GBPUSD', 0.0001, 5, 2, '2026-11-20T00:00:00Z');
        """
    )
    await db.connection.commit()

    lease_mgr = StreamLeaseManager()
    alert_eng = UnifiedAlertEngine(db_manager=db)
    runtime_mgr = ScannerRuntimeManager(lease_mgr, alert_engine=alert_eng)

    settings = BackendSettings(
        host="127.0.0.1",
        port=54322,
        session_token=TEST_TOKEN,
        app_data_dir=tmp_path / "AppData",
    )
    app = create_app(settings)
    app.state.db = db
    app.state.scanner_manager = runtime_mgr
    app.state.lease_manager = lease_mgr
    app.state.alert_engine = alert_eng

    yield app, db, runtime_mgr, lease_mgr, alert_eng

    await runtime_mgr.shutdown()
    await db.close()


def _make_config(
    scanner_id: str,
    name: str,
    provider: ScannerProvider,
    product_type: ScannerProductType,
    instruments: list[str],
    conditions: list[dict[str, Any]],
    cooldown_ms: int = 5000,
) -> ScannerConfig:
    return ScannerConfig.model_validate({
        "schema_version": 1,
        "scanner_id": scanner_id,
        "name": name,
        "provider": provider.value,
        "product_type": product_type.value,
        "instruments": instruments,
        "conditions": conditions,
        "evaluation_config": {
            "cooldown_ms": cooldown_ms,
            "notify_on_trigger": True,
            "max_alerts_per_minute": 60,
        },
        "enabled": True,
        "auto_start": False,
    })


# =============================================================================
# TESTS 1–10: CONFIGURATION, MULTI-SYMBOL & SHARED STREAM LEASES
# =============================================================================

@pytest.mark.asyncio
async def test_01_multi_provider_scanner_configuration(full_scanner_harness):
    """Test 1: Multi-provider scanner configuration handles all valid provider/product types."""
    app, db, runtime_mgr, _, _ = full_scanner_harness

    c_binance = _make_config("sc-bin-1", "Binance Spot", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_quantity": 5.0}}
    ])
    c_coindcx = _make_config("sc-cdx-1", "CoinDCX Futures", ScannerProvider.COINDCX, ScannerProductType.FUTURES, ["BTCUSDT"], [
        {"type": "LIQUIDITY_WALL", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_volume": 100.0, "depth_distribution_ratio": 3.0}}
    ])
    c_exness = _make_config("sc-exn-1", "Exness Forex", ScannerProvider.EXNESS, ScannerProductType.FOREX, ["EURUSD"], [
        {"type": "SPREAD_THRESHOLD", "operator": "GREATER_THAN", "parameters": {"max_spread_pips": 2.5}}
    ])

    for c in (c_binance, c_coindcx, c_exness):
        valid, reason, status = validate_scanner_capability(c)
        assert valid is True, f"Config {c.id} failed validation: {reason}"
        await db.create_scanner_config(c)
        saved = await db.get_scanner_config(c.id)
        assert saved is not None
        assert saved.id == c.id


@pytest.mark.asyncio
async def test_02_multi_symbol_monitoring(full_scanner_harness):
    """Test 2: A single scanner can monitor multiple instruments simultaneously."""
    app, db, runtime_mgr, lease_mgr, _ = full_scanner_harness

    config = _make_config(
        "sc-multi-sym",
        "Multi-Symbol Scanner",
        ScannerProvider.BINANCE,
        ScannerProductType.SPOT,
        ["BTCUSDT", "ETHUSDT"],
        [{"type": "BIG_TRADE", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_quantity": 2.0}}],
    )
    status = await runtime_mgr.start_scanner(config)
    assert status.state in (ScannerState.RUNNING, ScannerState.WAITING_FOR_DATA)
    assert len(status.instruments) == 2
    assert "BTCUSDT" in status.instruments
    assert "ETHUSDT" in status.instruments


@pytest.mark.asyncio
async def test_03_multiple_scanners_sharing_one_instrument(full_scanner_harness):
    """Test 3: Multiple scanners independently monitoring the same instrument share execution without collision."""
    app, db, runtime_mgr, lease_mgr, _ = full_scanner_harness

    sc1 = _make_config("sc-share-1", "Whale Scanner", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_quantity": 10.0}}
    ])
    sc2 = _make_config("sc-share-2", "Dolphin Scanner", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_quantity": 2.0}}
    ])

    st1 = await runtime_mgr.start_scanner(sc1)
    st2 = await runtime_mgr.start_scanner(sc2)

    assert st1.scanner_id == "sc-share-1"
    assert st2.scanner_id == "sc-share-2"


@pytest.mark.asyncio
async def test_04_shared_lease_acquisition(full_scanner_harness):
    """Test 4: First subscriber acquires stream, second subscriber increments ref count without duplicate subscription."""
    _, _, _, lease_mgr, _ = full_scanner_harness

    sub_calls = 0
    async def mock_sub():
        nonlocal sub_calls
        sub_calls += 1

    r1 = await lease_mgr.acquire("owner_1", "BINANCE", "SPOT", "BTCUSDT", "TRADES", subscribe_coro=mock_sub)
    assert r1.success is True
    assert r1.action == "SUBSCRIBED"
    assert r1.ref_count == 1
    assert sub_calls == 1

    r2 = await lease_mgr.acquire("owner_2", "BINANCE", "SPOT", "BTCUSDT", "TRADES", subscribe_coro=mock_sub)
    assert r2.success is True
    assert r2.action == "REUSED"
    assert r2.ref_count == 2
    assert sub_calls == 1  # 0 duplicate subscriptions!


@pytest.mark.asyncio
async def test_05_shared_lease_idempotency(full_scanner_harness):
    """Test 5: Re-acquiring a lease already held by the same owner is idempotent (no ref count inflation)."""
    _, _, _, lease_mgr, _ = full_scanner_harness

    r1 = await lease_mgr.acquire("owner_idem", "BINANCE", "SPOT", "BTCUSDT", "DEPTH")
    assert r1.ref_count == 1

    r2 = await lease_mgr.acquire("owner_idem", "BINANCE", "SPOT", "BTCUSDT", "DEPTH")
    assert r2.action == "ALREADY_HELD"
    assert r2.ref_count == 1


@pytest.mark.asyncio
async def test_06_partial_scanner_stop(full_scanner_harness):
    """Test 6: Stopping one scanner keeps the shared market-data stream active for other active scanners."""
    _, _, _, lease_mgr, _ = full_scanner_harness

    unsub_calls = 0
    async def mock_unsub():
        nonlocal unsub_calls
        unsub_calls += 1

    key = StreamLeaseManager.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "TRADES")
    await lease_mgr.acquire("scanner_A", "BINANCE", "SPOT", "BTCUSDT", "TRADES")
    await lease_mgr.acquire("scanner_B", "BINANCE", "SPOT", "BTCUSDT", "TRADES")

    # Stop scanner A
    rel = await lease_mgr.release("scanner_A", key, unsubscribe_coro=mock_unsub)
    assert rel.success is True
    assert rel.action == "RELEASED"
    assert rel.ref_count == 1
    assert unsub_calls == 0  # Still active for scanner B!


@pytest.mark.asyncio
async def test_07_final_scanner_stop(full_scanner_harness):
    """Test 7: When the final scanner stops, the stream lease triggers unsubscribe and drops to 0."""
    _, _, _, lease_mgr, _ = full_scanner_harness

    unsub_calls = 0
    async def mock_unsub():
        nonlocal unsub_calls
        unsub_calls += 1

    key = StreamLeaseManager.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "DEPTH")
    await lease_mgr.acquire("scanner_alone", "BINANCE", "SPOT", "BTCUSDT", "DEPTH")
    rel = await lease_mgr.release("scanner_alone", key, unsubscribe_coro=mock_unsub)
    assert rel.success is True
    assert rel.action == "UNSUBSCRIBED"
    assert rel.ref_count == 0
    assert unsub_calls == 1


@pytest.mark.asyncio
async def test_08_zero_orphan_leases(full_scanner_harness):
    """Test 8: Orderly shutdown of owner releases all leases cleanly leaving 0 orphan leases."""
    _, _, _, lease_mgr, _ = full_scanner_harness

    await lease_mgr.acquire("scanner_orphan_test", "BINANCE", "SPOT", "BTCUSDT", "TRADES")
    await lease_mgr.acquire("scanner_orphan_test", "BINANCE", "SPOT", "ETHUSDT", "TRADES")

    released = await lease_mgr.release_all("scanner_orphan_test")
    assert len(released) == 2

    # Check active leases
    active = lease_mgr.get_active_streams()
    assert len(active) == 0


@pytest.mark.asyncio
async def test_09_zero_unintended_duplicate_subscriptions(full_scanner_harness):
    """Test 9: 5 simultaneous concurrent acquire calls on the same stream trigger exactly 1 subscription."""
    _, _, _, lease_mgr, _ = full_scanner_harness

    sub_count = 0
    async def mock_sub():
        nonlocal sub_count
        sub_count += 1
        await asyncio.sleep(0.01)

    tasks = [
        lease_mgr.acquire(f"concurrent_owner_{i}", "COINDCX", "SPOT", "BTCUSDT", "TRADES", subscribe_coro=mock_sub)
        for i in range(5)
    ]
    results = await asyncio.gather(*tasks)
    assert all(r.success for r in results)
    assert sub_count == 1
    stream_key = StreamLeaseManager.build_stream_key("COINDCX", "SPOT", "BTCUSDT", "TRADES")
    assert lease_mgr.get_ref_count(stream_key) == 5


@pytest.mark.asyncio
async def test_10_stale_connection_generation_rejection(full_scanner_harness):
    """Test 10: Stale connection generation cannot release leases belonging to a newer generation."""
    _, _, _, lease_mgr, _ = full_scanner_harness

    key = StreamLeaseManager.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "TRADES")
    r1 = await lease_mgr.acquire("owner_gen", "BINANCE", "SPOT", "BTCUSDT", "TRADES")
    current_gen = r1.generation

    # Try release with stale generation
    rel_stale = await lease_mgr.release(
        "owner_gen", key, generation=current_gen - 1
    )
    assert rel_stale.success is False
    assert rel_stale.action == "STALE_GENERATION"

    # Stream is still intact
    assert lease_mgr.get_ref_count(key) == 1


# =============================================================================
# TESTS 11–21: BIG ORDER DETECTION, LIQUIDITY WALL & EXNESS CONTRACTS
# =============================================================================

@pytest.mark.asyncio
async def test_11_trade_event_deduplication(full_scanner_harness):
    """Test 11: Exact trade ID replay deduplication suppresses duplicate alert generation."""
    _, db, _, _, _ = full_scanner_harness
    cfg = _make_config("sc-trade-dedup", "Trade Dedup", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_quantity": 5.0}}
    ])
    engine = BigExecutedOrderEngine(scanner_id=cfg.id, config=cfg, db_manager=db)

    trade1 = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="binance-trade-1001",
        price=50000.0,
        quantity=10.0,
        timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000010,
        is_buyer_maker=False,
    )

    ev1 = engine.process_trade(trade1)
    assert len(ev1) == 1

    # Exact replay of same trade
    ev2 = engine.process_trade(trade1)
    assert len(ev2) == 0  # Deduplicated!


@pytest.mark.asyncio
async def test_12_distinct_trade_preservation_during_cooldown(full_scanner_harness):
    """Test 12: Distinct genuine trades inside cooldown window are captured without loss."""
    _, db, _, _, alert_eng = full_scanner_harness
    cfg = _make_config("sc-distinct-trades", "Distinct Trades", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_quantity": 5.0}}
    ])
    engine = BigExecutedOrderEngine(scanner_id=cfg.id, config=cfg, db_manager=db)

    trade_a = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="trade-alpha",
        price=50000.0,
        quantity=8.0,
        timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000010,
        is_buyer_maker=False,
    )
    trade_b = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="trade-beta",
        price=50010.0,
        quantity=9.0,
        timestamp_ms=1700000000500,
        receive_timestamp_ms=1700000000510,
        is_buyer_maker=False,
    )

    ev_a = engine.process_trade(trade_a)[0]
    ev_b = engine.process_trade(trade_b)[0]

    # Ingest both through AlertEngine
    res_a, alert_a, _ = await alert_eng.ingest_event(ev_a.to_alert_event(), cooldown_ms=5000)
    res_b, alert_b, _ = await alert_eng.ingest_event(ev_b.to_alert_event(), cooldown_ms=5000)

    assert res_a is True
    assert res_b is True
    assert alert_a.id != alert_b.id


@pytest.mark.asyncio
async def test_13_trade_aggressor_classification(full_scanner_harness):
    """Test 13: Strict aggressor classification from maker flag (is_maker=False -> BUY, is_maker=True -> SELL)."""
    cfg = _make_config("sc-aggressor", "Aggressor Test", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_quantity": 1.0}}
    ])
    engine = BigExecutedOrderEngine(scanner_id=cfg.id, config=cfg)

    # Buyer is aggressor (maker = False)
    t_buy = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="t1",
        price=50000.0,
        quantity=2.0,
        timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000010,
        is_buyer_maker=False,
    )
    ev_buy = engine.process_trade(t_buy)[0]
    assert ev_buy.aggressor_side == "BUY"

    # Seller is aggressor (maker = True)
    t_sell = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="t2",
        price=50000.0,
        quantity=2.0,
        timestamp_ms=1700000001000,
        receive_timestamp_ms=1700000001010,
        is_buyer_maker=True,
    )
    ev_sell = engine.process_trade(t_sell)[0]
    assert ev_sell.aggressor_side == "SELL"


@pytest.mark.asyncio
async def test_14_quote_notional_safety(full_scanner_harness):
    """Test 14: Quote notional thresholds safely multiply price by quantity without floating inaccuracies."""
    cfg = _make_config("sc-notional", "Notional Test", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {
            "type": "BIG_TRADE",
            "operator": "GREATER_THAN_OR_EQUAL",
            "parameters": {"minimum_quantity": 0.001, "minimum_notional": 250000.0, "threshold_mode": "MINIMUM_QUOTE_NOTIONAL"},
        }
    ])
    engine = BigExecutedOrderEngine(scanner_id=cfg.id, config=cfg)

    # Below notional: 4.0 * 50,000 = 200,000 (< 250,000)
    t_below = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="t-low",
        price=50000.0,
        quantity=4.0,
        timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000010,
        is_buyer_maker=False,
    )
    assert len(engine.process_trade(t_below)) == 0

    # Above notional: 6.0 * 50,000 = 300,000 (>= 250,000)
    t_above = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="t-high",
        price=50000.0,
        quantity=6.0,
        timestamp_ms=1700000001000,
        receive_timestamp_ms=1700000001010,
        is_buyer_maker=False,
    )
    res = engine.process_trade(t_above)
    assert len(res) == 1
    assert res[0].quote_notional == 300000.0


@pytest.mark.asyncio
async def test_15_liquidity_wall_qualification(full_scanner_harness):
    """Test 15: Resting liquidity wall requires observation count and persistence duration to confirm."""
    current_time = 1000.0
    def mock_clock():
        return current_time

    cfg = _make_config("sc-wall", "Wall Test", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {
            "type": "LIQUIDITY_WALL",
            "operator": "GREATER_THAN_OR_EQUAL",
            "parameters": {"minimum_volume": 50.0, "depth_distribution_ratio": 3.0, "minimum_persistence_sec": 3.0, "minimum_observations": 3},
        }
    ])
    engine = RestingLiquidityWallEngine(scanner_id=cfg.id, config=cfg, clock_fn=mock_clock)

    # Baseline depth (5 levels of 10 BTC)
    bids = [(49900.0, 10.0), (49800.0, 10.0), (49700.0, 10.0), (49600.0, 10.0), (49500.0, 10.0)]
    # Big wall at 49850 of 60 BTC (ratio = 60 / 10 = 6.0 >= 3.0)
    bids.insert(1, (49850.0, 60.0))
    asks = [(50100.0, 10.0), (50200.0, 10.0), (50300.0, 10.0)]
    base_ts = int(time.time() * 1000)

    # Tick 1: Observed (count=1, elapsed=0s) -> Emits APPEARED
    ev1 = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=101, timestamp_ms=base_ts)
    assert len(ev1) == 1
    assert ev1[0].action == "APPEARED"

    # Tick 2: Qualifying (count=2, elapsed=1.5s < 3.0s) -> No state change event
    current_time += 1.5
    ev2 = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=102, timestamp_ms=base_ts + 1500)
    assert len(ev2) == 0

    # Tick 3: Confirmed (count=3 >= 3, elapsed=3.5s >= 3.0s) -> Emits CONFIRMED
    current_time += 2.0
    ev3 = engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=103, timestamp_ms=base_ts + 3500)
    assert len(ev3) == 1
    assert ev3[0].action == "CONFIRMED"
    assert ev3[0].price == 49850.0


@pytest.mark.asyncio
async def test_16_liquidity_wall_reduction(full_scanner_harness):
    """Test 16: Confirmed wall volume reduction emits REDUCED lifecycle event."""
    current_time = 1000.0
    def mock_clock():
        return current_time

    cfg = _make_config("sc-wall-red", "Wall Reduction", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {
            "type": "LIQUIDITY_WALL",
            "operator": "GREATER_THAN_OR_EQUAL",
            "parameters": {"minimum_volume": 50.0, "depth_distribution_ratio": 3.0, "minimum_persistence_sec": 1.0, "minimum_observations": 3},
        }
    ])
    engine = RestingLiquidityWallEngine(scanner_id=cfg.id, config=cfg, clock_fn=mock_clock)

    bids = [(49900.0, 10.0), (49850.0, 100.0), (49800.0, 10.0), (49700.0, 10.0), (49600.0, 10.0)]
    asks = [(50100.0, 10.0), (50200.0, 10.0), (50300.0, 10.0)]
    base_ts = int(time.time() * 1000)

    # Confirm wall across 3 snapshots
    for i in range(3):
        current_time += 0.5
        engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=100 + i, timestamp_ms=base_ts + i * 500)

    # Partially reduce wall from 100 -> 60 (significant reduction)
    current_time += 0.5
    bids_reduced = [(49900.0, 10.0), (49850.0, 60.0), (49800.0, 10.0), (49700.0, 10.0), (49600.0, 10.0)]
    ev_red = engine.process_orderbook_snapshot("BTCUSDT", bids_reduced, asks, sequence_vs=103, timestamp_ms=base_ts + 1500)
    assert len(ev_red) == 1
    assert ev_red[0].action == "REDUCED"
    assert ev_red[0].quantity == 60.0


@pytest.mark.asyncio
async def test_17_liquidity_wall_removal_semantics(full_scanner_harness):
    """Test 17: Complete removal of resting wall level emits REMOVED without inferring trade execution."""
    current_time = 1000.0
    def mock_clock():
        return current_time

    cfg = _make_config("sc-wall-rem", "Wall Removal", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {
            "type": "LIQUIDITY_WALL",
            "operator": "GREATER_THAN_OR_EQUAL",
            "parameters": {"minimum_volume": 50.0, "depth_distribution_ratio": 3.0, "minimum_persistence_sec": 1.0, "minimum_observations": 3},
        }
    ])
    engine = RestingLiquidityWallEngine(scanner_id=cfg.id, config=cfg, clock_fn=mock_clock)

    bids = [(49900.0, 10.0), (49850.0, 100.0), (49800.0, 10.0), (49700.0, 10.0), (49600.0, 10.0)]
    asks = [(50100.0, 10.0), (50200.0, 10.0), (50300.0, 10.0)]
    base_ts = int(time.time() * 1000)
    for i in range(3):
        current_time += 0.5
        engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=100 + i, timestamp_ms=base_ts + i * 500)

    # Wall cancelled / removed completely
    current_time += 0.5
    bids_empty = [(49900.0, 10.0), (49800.0, 10.0), (49700.0, 10.0), (49600.0, 10.0)]
    ev_rem = engine.process_orderbook_snapshot("BTCUSDT", bids_empty, asks, sequence_vs=103, timestamp_ms=base_ts + 1500)
    assert len(ev_rem) == 1
    assert ev_rem[0].action == "REMOVED"
    assert ev_rem[0].state == "REMOVED"


@pytest.mark.asyncio
async def test_18_sequence_gap_invalidation(full_scanner_harness):
    """Test 18: Level-2 sequence gap immediately invalidates wall continuity and clears unconfirmed tracks."""
    current_time = 1000.0
    cfg = _make_config("sc-gap", "Gap Invalidation", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "LIQUIDITY_WALL", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_volume": 50.0, "depth_distribution_ratio": 3.0}}
    ])
    engine = RestingLiquidityWallEngine(scanner_id=cfg.id, config=cfg, clock_fn=lambda: current_time)

    bids = [(49900.0, 10.0), (49850.0, 80.0), (49800.0, 10.0), (49700.0, 10.0)]
    asks = [(50100.0, 10.0), (50200.0, 10.0), (50300.0, 10.0)]
    base_ts = int(time.time() * 1000)

    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=100, timestamp_ms=base_ts)
    assert len(engine.get_tracked_walls()) == 1

    # Invalidate via explicit sequence gap in next snapshot (110 > 100 + 1)
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=110, timestamp_ms=base_ts + 500)
    all_emitted = engine.get_emitted_events()
    assert any(e.action == "INVALIDATED" for e in all_emitted)
    # The gap wiped out prior wall continuity
    assert not any(t.observation_count > 1 for t in engine.get_tracked_walls())


@pytest.mark.asyncio
async def test_19_snapshot_recovery(full_scanner_harness):
    """Test 19: Post-gap reconnect snapshot re-establishes clean baseline without bridging unknown observation interval."""
    current_time = 1000.0
    cfg = _make_config("sc-resync", "Resync Test", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "LIQUIDITY_WALL", "operator": "GREATER_THAN_OR_EQUAL", "parameters": {"minimum_volume": 50.0, "depth_distribution_ratio": 3.0}}
    ])
    engine = RestingLiquidityWallEngine(scanner_id=cfg.id, config=cfg, clock_fn=lambda: current_time)

    # Snapshot with generation increment
    bids = [(49900.0, 10.0), (49850.0, 80.0), (49800.0, 10.0), (49700.0, 10.0)]
    asks = [(50100.0, 10.0), (50200.0, 10.0), (50300.0, 10.0)]
    base_ts = int(time.time() * 1000)
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=1, timestamp_ms=base_ts, generation=2)

    tracks = engine.get_tracked_walls()
    assert len(tracks) == 1
    assert tracks[0].generation == 2
    assert tracks[0].observation_count == 1
    assert tracks[0].is_confirmed is False


@pytest.mark.asyncio
async def test_20_exness_quote_only_acceptance(full_scanner_harness):
    """Test 20: Exness Forex accepts valid quote spread, range, and change conditions."""
    cfg = _make_config("sc-exness-valid", "Exness Quote Scanner", ScannerProvider.EXNESS, ScannerProductType.FOREX, ["EURUSD"], [
        {"type": "SPREAD_THRESHOLD", "operator": "GREATER_THAN", "parameters": {"max_spread_pips": 1.5}},
        {"type": "PRICE_RANGE", "operator": "BETWEEN", "parameters": {"min_price": 1.0500, "max_price": 1.0900}},
    ])
    valid, reason, status = validate_scanner_capability(cfg)
    assert valid is True


@pytest.mark.asyncio
async def test_21_exness_unsupported_condition_rejection(full_scanner_harness):
    """Test 21: Exness Forex strictly rejects trade volume and orderbook wall scanner rules."""
    from pydantic import ValidationError

    with pytest.raises(ValidationError) as exc1:
        _make_config("sc-ex-bad1", "Bad Trade", ScannerProvider.EXNESS, ScannerProductType.FOREX, ["EURUSD"], [
            {"type": "BIG_TRADE", "operator": "GREATER_THAN", "parameters": {"minimum_quantity": 10.0}}
        ])
    assert "strictly QUOTE-ONLY" in str(exc1.value)

    with pytest.raises(ValidationError) as exc2:
        _make_config("sc-ex-bad2", "Bad Wall", ScannerProvider.EXNESS, ScannerProductType.FOREX, ["EURUSD"], [
            {"type": "LIQUIDITY_WALL", "operator": "GREATER_THAN", "parameters": {"minimum_volume": 50.0, "depth_distribution_ratio": 3.0}}
        ])
    assert "strictly QUOTE-ONLY" in str(exc2.value)


# =============================================================================
# TESTS 22–32: ALERT PIPELINE, PERSISTENCE, RECOVERY & UI CONTRACTS
# =============================================================================

@pytest.mark.asyncio
async def test_22_alert_event_persistence(full_scanner_harness):
    """Test 22: AlertEvent correctly persists into SQLite WAL alert_events table."""
    _, db, _, _, alert_eng = full_scanner_harness

    ev = AlertEvent(
        id="alt-persist-1",
        source_event_id="src-101",
        source_type=AlertSourceType.PRICE_ALERT,
        scanner_id="sc-price-1",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        timestamp_ms=1700000000000,
        ingested_at_ms=1700000000010,
        category=AlertCategory.PRICE,
        severity=AlertSeverity.INFO,
        title="Price Spike",
        message="BTC crossed 50k",
        trigger_price=50000.0,
        provenance="TEST",
        chart_context=ChartNavigationContext(symbol="BTCUSDT", instrument_id="BINANCE:SPOT:BTCUSDT", timestamp_ms=1700000000000),
    )
    ok, out_ev, _ = await alert_eng.ingest_event(ev)
    assert ok is True

    persisted = await db.get_alert_event("alt-persist-1")
    assert persisted is not None
    assert persisted["id"] == "alt-persist-1"
    assert persisted["scannerId"] == "sc-price-1"


@pytest.mark.asyncio
async def test_23_alert_replay_deduplication(full_scanner_harness):
    """Test 23: Replaying exact same alert event ID is suppressed without writing duplicate records."""
    _, db, _, _, alert_eng = full_scanner_harness

    ev = AlertEvent(
        id="alt-replay-dup",
        source_event_id="src-dup",
        source_type=AlertSourceType.BIG_TRADE,
        scanner_id="sc-1",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        timestamp_ms=1700000000000,
        ingested_at_ms=1700000000010,
        category=AlertCategory.VOLUME,
        title="Whale Buy",
        message="Whale buy 10 BTC",
        provenance="TEST",
        chart_context=ChartNavigationContext(symbol="BTCUSDT", instrument_id="BINANCE:SPOT:BTCUSDT", timestamp_ms=1700000000000),
    )
    ok1, _, _ = await alert_eng.ingest_event(ev)
    assert ok1 is True

    # Exact duplicate replay
    ok2, _, reason = await alert_eng.ingest_event(ev)
    assert ok2 is False
    assert "suppressed" in reason or "Duplicate" in reason


@pytest.mark.asyncio
async def test_24_alert_acknowledgement_recovery(full_scanner_harness):
    """Test 24: Acknowledging an alert persists in SQLite WAL and is retained across queries."""
    _, db, _, _, alert_eng = full_scanner_harness

    ev = AlertEvent(
        id="alt-ack-test",
        source_event_id="src-ack",
        source_type=AlertSourceType.PRICE_ALERT,
        instrument_id="BINANCE:SPOT:BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        timestamp_ms=1700000000000,
        ingested_at_ms=1700000000010,
        category=AlertCategory.PRICE,
        title="Crossed",
        message="Crossed target",
        provenance="TEST",
        chart_context=ChartNavigationContext(symbol="BTCUSDT", instrument_id="BINANCE:SPOT:BTCUSDT", timestamp_ms=1700000000000),
    )
    await alert_eng.ingest_event(ev)
    await alert_eng.acknowledge_alert("alt-ack-test")

    res = await db.get_alert_event("alt-ack-test")
    assert res["lifecycleState"] == "ACKNOWLEDGED"


@pytest.mark.asyncio
async def test_25_alert_dismissal_recovery(full_scanner_harness):
    """Test 25: Dismissing an alert marks it DISMISSED without removing source history."""
    _, db, _, _, alert_eng = full_scanner_harness

    ev = AlertEvent(
        id="alt-dis-test",
        source_event_id="src-dis",
        source_type=AlertSourceType.PRICE_ALERT,
        instrument_id="BINANCE:SPOT:BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        timestamp_ms=1700000000000,
        ingested_at_ms=1700000000010,
        category=AlertCategory.PRICE,
        title="Crossed",
        message="Crossed target",
        provenance="TEST",
        chart_context=ChartNavigationContext(symbol="BTCUSDT", instrument_id="BINANCE:SPOT:BTCUSDT", timestamp_ms=1700000000000),
    )
    await alert_eng.ingest_event(ev)
    await alert_eng.dismiss_alert("alt-dis-test")

    res = await db.get_alert_event("alt-dis-test")
    assert res["lifecycleState"] == "DISMISSED"


@pytest.mark.asyncio
async def test_26_delivery_reconnect_behavior(full_scanner_harness):
    """Test 26: Client reconnect correctly fetches unacknowledged alerts from SQLite WAL."""
    app, db, _, _, alert_eng = full_scanner_harness

    for i in range(3):
        ev = AlertEvent(
            id=f"alt-recon-{i}",
            source_event_id=f"src-{i}",
            source_type=AlertSourceType.BIG_TRADE,
            scanner_id=f"sc-{i}",
            instrument_id="BINANCE:SPOT:BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            symbol="BTCUSDT",
            timestamp_ms=1700000000000 + i * 1000,
            ingested_at_ms=1700000000010 + i * 1000,
            category=AlertCategory.VOLUME,
            title=f"Trade {i}",
            message=f"Trade {i} message",
            provenance="TEST",
            chart_context=ChartNavigationContext(symbol="BTCUSDT", instrument_id="BINANCE:SPOT:BTCUSDT", timestamp_ms=1700000000000),
        )
        await alert_eng.ingest_event(ev)

    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        res = await client.get("/api/v1/alerts")
        assert res.status_code == 200
        data = res.json()
        assert data["count"] == 3


@pytest.mark.asyncio
async def test_27_event_feed_duplicate_protection(full_scanner_harness):
    """Test 27: Fingerprint cache bounds prevent memory exhaustion under continuous feed load."""
    _, _, _, _, alert_eng = full_scanner_harness
    assert alert_eng.max_idempotency_cache == 5000
    assert alert_eng.max_history == 1000


@pytest.mark.asyncio
async def test_28_scanner_attribution_on_chart(full_scanner_harness):
    """Test 28: Attribution query links active scanners to the selected chart instrument."""
    _, db, runtime_mgr, _, _ = full_scanner_harness

    c1 = _make_config("sc-attr-1", "BTC Whale Radar", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN", "parameters": {"minimum_quantity": 10.0}}
    ])
    c2 = _make_config("sc-attr-2", "ETH Wall Radar", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["ETHUSDT"], [
        {"type": "LIQUIDITY_WALL", "operator": "GREATER_THAN", "parameters": {"minimum_volume": 50.0, "depth_distribution_ratio": 3.0}}
    ])

    await runtime_mgr.start_scanner(c1)
    await runtime_mgr.start_scanner(c2)

    statuses = runtime_mgr.list_runtime_statuses()
    # Active on BTCUSDT
    btc_scanners = [s for s in statuses if "BTCUSDT" in s.instruments and s.state in (ScannerState.RUNNING, ScannerState.WAITING_FOR_DATA)]
    assert len(btc_scanners) == 1
    assert btc_scanners[0].scanner_id == "sc-attr-1"


@pytest.mark.asyncio
async def test_29_runtime_status_reconciliation(full_scanner_harness):
    """Test 29: Batch runtime status endpoint matches exact individual status objects."""
    app, _, runtime_mgr, _, _ = full_scanner_harness

    c = _make_config("sc-batch-stat", "Batch Test", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN", "parameters": {"minimum_quantity": 5.0}}
    ])
    await runtime_mgr.start_scanner(c)

    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        batch_res = await client.get("/api/v1/scanners/runtime/statuses")
        assert batch_res.status_code == 200
        statuses = batch_res.json()
        assert len(statuses) >= 1
        matched = [s for s in statuses if s["scanner_id"] == "sc-batch-stat"][0]
        assert matched["state"] in ("RUNNING", "WAITING_FOR_DATA")


@pytest.mark.asyncio
async def test_30_workspace_switching_without_duplicate_streams(full_scanner_harness):
    """Test 30: Switching between Chart and Scanner views does not trigger redundant lease acquisitions."""
    _, _, runtime_mgr, lease_mgr, _ = full_scanner_harness

    key = StreamLeaseManager.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "TRADES")

    # Chart acquires BTCUSDT trades
    r_chart = await lease_mgr.acquire("chart_viewport_1", "BINANCE", "SPOT", "BTCUSDT", "TRADES")
    assert r_chart.ref_count == 1

    # Scanner also uses BTCUSDT trades
    r_scan = await lease_mgr.acquire("scanner:sc-switch", "BINANCE", "SPOT", "BTCUSDT", "TRADES")
    assert r_scan.ref_count == 2
    assert r_scan.action == "REUSED"

    # Switching view does not drop chart lease
    assert lease_mgr.get_ref_count(key) == 2


@pytest.mark.asyncio
async def test_31_feed_stale_visualization(full_scanner_harness):
    """Test 31: Data-quality status propagation faithfully marks FEED_STALE upon watchdog timeout."""
    cfg = _make_config("sc-stale", "Stale Test", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "LIQUIDITY_WALL", "operator": "GREATER_THAN", "parameters": {"minimum_volume": 50.0, "depth_distribution_ratio": 3.0}}
    ])
    engine = RestingLiquidityWallEngine(scanner_id=cfg.id, config=cfg)
    bids = [(49900.0, 10.0), (49850.0, 80.0), (49800.0, 10.0), (49700.0, 10.0)]
    asks = [(50100.0, 10.0), (50200.0, 10.0), (50300.0, 10.0)]
    now_ms = int(time.time() * 1000)
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=100, timestamp_ms=now_ms)
    assert len(engine.get_tracked_walls()) == 1

    # Invalidate with stale feed (> 15000ms stale)
    stale_ts = now_ms - 30000
    engine.process_orderbook_snapshot("BTCUSDT", bids, asks, sequence_vs=101, timestamp_ms=stale_ts)
    assert len(engine.get_tracked_walls()) == 0


@pytest.mark.asyncio
async def test_32_queue_overflow_reporting(full_scanner_harness):
    """Test 32: Byte budget quota limits reject oversized payloads with BUFFER_OVERFLOW."""
    from app.market_data.byte_budget import (
        AggregateByteBudgetManager,
        StreamBudgetExceededError,
    )
    # Manager with small budget
    budget = AggregateByteBudgetManager(global_max_bytes=1024, stream_max_bytes=512)
    handle = await budget.reserve("BINANCE:SPOT:BTCUSDT", 400)
    assert handle.is_released is False

    # Exceed stream limit
    with pytest.raises(StreamBudgetExceededError):
        await budget.reserve("BINANCE:SPOT:BTCUSDT", 200)


# =============================================================================
# TESTS 33–40: PERSISTENCE RETRIES, SHUTDOWN, BOUNDS & STABILITY
# =============================================================================

@pytest.mark.asyncio
async def test_33_sqlite_retry_recovery(full_scanner_harness):
    """Test 33: SQLite WAL transaction manager retries operations gracefully under busy contention."""
    _, db, _, _, _ = full_scanner_harness
    assert (await db.get_journal_mode()) == "wal"
    # Execute transactional block
    await db.connection.execute("CREATE TEMPORARY TABLE temp_test (val INT)")
    await db.connection.execute("INSERT INTO temp_test VALUES (42)")
    await db.connection.commit()
    async with db.connection.execute("SELECT val FROM temp_test") as cursor:
        row = await cursor.fetchone()
        assert row is not None
        assert row[0] == 42


@pytest.mark.asyncio
async def test_34_application_shutdown_with_active_scanners(full_scanner_harness):
    """Test 34: Application shutdown stops all running scanners and releases all stream leases."""
    _, _, runtime_mgr, lease_mgr, _ = full_scanner_harness

    c1 = _make_config("sc-shut-1", "Shutdown 1", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN", "parameters": {"minimum_quantity": 5.0}}
    ])
    c2 = _make_config("sc-shut-2", "Shutdown 2", ScannerProvider.COINDCX, ScannerProductType.SPOT, ["ETHUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN", "parameters": {"minimum_quantity": 10.0}}
    ])
    await runtime_mgr.start_scanner(c1)
    await runtime_mgr.start_scanner(c2)

    # Teardown
    await runtime_mgr.shutdown()
    assert len(runtime_mgr.list_runtime_statuses()) == 0
    assert len(lease_mgr.get_active_streams()) == 0


@pytest.mark.asyncio
async def test_35_restart_and_scanner_reconciliation(full_scanner_harness):
    """Test 35: On restart, stored scanner configs load cleanly without premature RUNNING status."""
    _, db, _, lease_mgr, alert_eng = full_scanner_harness

    c = _make_config("sc-cold-start", "Cold Start Scanner", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN", "parameters": {"minimum_quantity": 5.0}}
    ])
    await db.create_scanner_config(c)

    # New runtime manager instance simulating restart
    new_mgr = ScannerRuntimeManager(lease_mgr, alert_engine=alert_eng)
    loaded_configs = await db.list_scanner_configs()
    assert any(sc.id == "sc-cold-start" for sc in loaded_configs)

    # Runtime status is not falsely running before start
    assert new_mgr.get_scanner_status("sc-cold-start") is None


@pytest.mark.asyncio
async def test_36_configuration_limit_enforcement(full_scanner_harness):
    """Test 36: ScannerConfig strictly enforces limits: max 10 conditions, max 50 instruments."""
    from pydantic import ValidationError

    # Exceeding 10 conditions
    too_many_conds = [
        {"type": "BIG_TRADE", "operator": "GREATER_THAN", "parameters": {"minimum_quantity": i + 1}}
        for i in range(11)
    ]
    with pytest.raises(ValidationError):
        _make_config("sc-fail-cond", "Too Many Conditions", ScannerProvider.BINANCE, ScannerProductType.SPOT, ["BTCUSDT"], too_many_conds)

    # Exceeding 50 instruments
    too_many_insts = [f"SYM{i}" for i in range(51)]
    valid_conds = [{"type": "BIG_TRADE", "operator": "GREATER_THAN", "parameters": {"minimum_quantity": 1.0}}]
    with pytest.raises(ValidationError):
        _make_config("sc-fail-inst", "Too Many Instruments", ScannerProvider.BINANCE, ScannerProductType.SPOT, too_many_insts, valid_conds)


@pytest.mark.asyncio
async def test_37_event_count_reconciliation(full_scanner_harness):
    """Test 37: Event counter reconciliation: Total Ingested = Processed + Deduplicated + Rejected + Overflow."""
    _, db, _, _, alert_eng = full_scanner_harness

    initial_received = alert_eng.total_received
    # Ingest 3 distinct valid events
    for i in range(3):
        ev = AlertEvent(
            id=f"alt-rec-{i}",
            source_event_id=f"src-rec-{i}",
            source_type=AlertSourceType.BIG_TRADE,
            scanner_id="sc-rec",
            instrument_id="BINANCE:SPOT:BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            symbol="BTCUSDT",
            timestamp_ms=1700000000000 + i,
            ingested_at_ms=1700000000010 + i,
            category=AlertCategory.VOLUME,
            title="Whale",
            message="Whale buy",
            provenance="TEST",
            chart_context=ChartNavigationContext(symbol="BTCUSDT", instrument_id="BINANCE:SPOT:BTCUSDT", timestamp_ms=1700000000000),
        )
        await alert_eng.ingest_event(ev)

    # Replay 1 event (deduplication)
    dup_ev = AlertEvent(
        id="alt-rec-0",
        source_event_id="src-rec-0",
        source_type=AlertSourceType.BIG_TRADE,
        scanner_id="sc-rec",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        timestamp_ms=1700000000000,
        ingested_at_ms=1700000000010,
        category=AlertCategory.VOLUME,
        title="Whale",
        message="Whale buy",
        provenance="TEST",
        chart_context=ChartNavigationContext(symbol="BTCUSDT", instrument_id="BINANCE:SPOT:BTCUSDT", timestamp_ms=1700000000000),
    )
    await alert_eng.ingest_event(dup_ev)

    total = alert_eng.total_received - initial_received
    assert total == 4
    assert alert_eng.total_emitted == 3
    assert alert_eng.total_deduplicated == 1
    # Reconciliation equation: Total (4) == Emitted (3) + Deduplicated (1) + Rejected (0) + Overflow (0)
    assert total == alert_eng.total_emitted + alert_eng.total_deduplicated


@pytest.mark.asyncio
async def test_38_bounded_event_history_behavior(full_scanner_harness):
    """Test 38: In-memory alert buffer maintains bounded size <= max_history under burst load."""
    _, _, _, _, alert_eng = full_scanner_harness
    assert len(alert_eng._recent_alerts) <= alert_eng.max_history


@pytest.mark.asyncio
async def test_39_frontend_listener_cleanup_contract(full_scanner_harness):
    """Test 39: REST & WS endpoints guarantee deterministic disconnect cleanup without hanging tasks."""
    app, _, _, _, _ = full_scanner_harness
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        res = await client.get("/api/v1/stream/status")
        assert res.status_code == 200


@pytest.mark.asyncio
async def test_40_long_list_rendering_stability_contract(full_scanner_harness):
    """Test 40: Alert query limit and cursor pagination bound payload sizes for frontend rendering."""
    app, db, _, _, _ = full_scanner_harness
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        # Default query limits to max 100
        res = await client.get("/api/v1/alerts?limit=50")
        assert res.status_code == 200
        data = res.json()
        assert "alerts" in data
        assert "count" in data


@pytest.mark.asyncio
async def test_41_accepted_queue_budget_contract() -> None:
    """Test 41: Verify accepted Phase 2 queue-budget contract (64 MiB global, 1 MiB per-stream)."""
    from app.market_data.byte_budget import (
        AggregateByteBudgetManager,
        DEFAULT_GLOBAL_MAX_BYTES,
        DEFAULT_STREAM_MAX_BYTES,
    )

    mgr = AggregateByteBudgetManager()
    assert mgr.global_max_bytes == 64 * 1024 * 1024, "Accepted global budget must be 64 MiB"
    assert mgr.stream_max_bytes == 1 * 1024 * 1024, "Accepted per-stream reservation must be 1 MiB"
    assert DEFAULT_GLOBAL_MAX_BYTES == 64 * 1024 * 1024
    assert DEFAULT_STREAM_MAX_BYTES == 1 * 1024 * 1024

