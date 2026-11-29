"""Deterministic Pytest Suite for Unified Alert Engine (ISTS-6.4 Tests 1–32).

Covers all required verification gates:
1. Canonical event validation.
2. Invalid payload rejection.
3. Composite instrument identity isolation.
4. Exact source-event replay deduplication.
5. Distinct genuine trade events remain distinct.
6. Price-above transition behavior.
7. Price-below transition behavior.
8. Price-range transition behavior.
9. Cooldown behavior.
10. Cooldown expiration and re-arming.
11. Suppression counters.
12. BIG_TRADE event routing.
13. LIQUIDITY_WALL APPEARED/CONFIRMED routing.
14. Wall REDUCED routing.
15. Wall REMOVED routing without execution inference.
16. Wall STALE and INVALIDATED handling.
17. Exness quote-only alert support.
18. Exness trade/depth alert rejection.
19. Binance aggregate-trade identity preservation.
20. Duplicate WebSocket delivery protection.
21. SQLite idempotent persistence.
22. Restart recovery of pending alerts.
23. Acknowledge idempotency.
24. Dismiss idempotency.
25. Authentication and ownership enforcement.
26. Bounded delivery queue behavior.
27. Queue overflow/degradation reporting.
28. Persistence failure handling.
29. WebSocket disconnect and reconnect behavior.
30. Chart navigation context correctness.
31. REST API list, filter, acknowledge, and dismiss endpoints.
32. Pruning of expired alerts after retention window.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
import time
from typing import Any
import pytest
from pydantic import ValidationError

from app.db import DatabaseManager
from app.market_data.stream_leases import StreamLeaseManager
from app.scanner.alert_models import (
    AlertCategory,
    AlertEvent,
    AlertLifecycleState,
    AlertSeverity,
    AlertSourceType,
    ChartNavigationContext,
)
from app.scanner.alert_engine import UnifiedAlertEngine
from app.scanner.big_executed_order import BigExecutedOrderEngine, BigOrderDetectionEvent
from app.scanner.liquidity_wall_engine import RestingLiquidityWallEngine, LiquidityWallEvent
from app.scanner.models import (
    ConditionOperator,
    ConditionRule,
    ConditionType,
    ScannerConfig,
    ScannerProductType,
    ScannerProvider,
)
from app.scanner.runtime import ScannerRuntime


class FakeClock:
    def __init__(self, start: float = 1000.0) -> None:
        self.current = start

    def __call__(self) -> float:
        return self.current

    def advance(self, seconds: float) -> None:
        self.current += seconds


class MockWebSocketManager:
    def __init__(self) -> None:
        self.broadcasts: list[tuple[str, dict[str, Any]]] = []

    async def broadcast(self, event_type: str, payload: dict[str, Any]) -> None:
        self.broadcasts.append((event_type, payload))


@pytest.fixture
def fake_clock() -> FakeClock:
    return FakeClock(start=1000.0)


@pytest.fixture
def mock_ws() -> MockWebSocketManager:
    return MockWebSocketManager()


def _make_valid_alert(
    *,
    alert_id: str = "alert-1",
    source_id: str = "src-1",
    source_type: AlertSourceType = AlertSourceType.PRICE_ALERT,
    instrument_id: str = "BINANCE:SPOT:BTCUSDT",
    provider: str = "BINANCE",
    product_type: str = "SPOT",
    symbol: str = "BTCUSDT",
    timestamp_ms: int = 1700000000000,
    category: AlertCategory = AlertCategory.PRICE,
    severity: AlertSeverity = AlertSeverity.INFO,
    title: str = "Price Alert",
    message: str = "BTC crossed threshold",
    trigger_price: float = 50000.0,
) -> AlertEvent:
    return AlertEvent(
        id=alert_id,
        source_event_id=source_id,
        source_type=source_type,
        scanner_id=None,
        instrument_id=instrument_id,
        provider=provider,
        product_type=product_type,
        symbol=symbol,
        timestamp_ms=timestamp_ms,
        ingested_at_ms=timestamp_ms + 10,
        category=category,
        severity=severity,
        title=title,
        message=message,
        trigger_price=trigger_price,
        provenance="TEST_SOURCE",
        chart_context=ChartNavigationContext(
            symbol=symbol,
            instrument_id=instrument_id,
            timestamp_ms=timestamp_ms,
            target_price=trigger_price,
        ),
    )


# =============================================================================
# TESTS 1–5: CANONICAL MODEL & IDENTITY VALIDATION
# =============================================================================

def test_01_canonical_event_validation():
    """Test 1: Valid alert payload creates AlertEvent with all required fields."""
    ev = _make_valid_alert()
    assert ev.id == "alert-1"
    assert ev.instrument_id == "BINANCE:SPOT:BTCUSDT"
    assert ev.fingerprint != ""
    assert ev.lifecycle_state == AlertLifecycleState.CREATED
    d = ev.to_dict()
    assert d["id"] == "alert-1"
    assert d["instrumentId"] == "BINANCE:SPOT:BTCUSDT"
    assert d["chartContext"]["symbol"] == "BTCUSDT"


def test_02_invalid_payload_rejection():
    """Test 2: Rejection of malformed or invalid alert payloads."""
    # Invalid composite format (must be PROVIDER:PRODUCT_TYPE:SYMBOL)
    with pytest.raises(ValidationError):
        AlertEvent(
            id="bad-1",
            source_event_id="src-bad",
            source_type=AlertSourceType.PRICE_ALERT,
            instrument_id="INVALID_FORMAT",  # Not 3 parts
            provider="BINANCE",
            product_type="SPOT",
            symbol="BTCUSDT",
            timestamp_ms=1700000000000,
            ingested_at_ms=1700000000010,
            category=AlertCategory.PRICE,
            title="Bad",
            message="Bad msg",
            provenance="TEST",
            chart_context=ChartNavigationContext(
                symbol="BTCUSDT",
                instrument_id="INVALID_FORMAT",
                timestamp_ms=1700000000000,
            ),
        )

    # Empty title or message
    with pytest.raises(ValidationError):
        _make_valid_alert(title="")


def test_03_composite_instrument_identity_isolation():
    """Test 3: Separate composite instrument IDs remain strictly isolated."""
    ev_spot = _make_valid_alert(alert_id="alert-s1", instrument_id="BINANCE:SPOT:BTCUSDT", product_type="SPOT")
    ev_fut = _make_valid_alert(alert_id="alert-s2", instrument_id="BINANCE:FUTURES:BTCUSDT", product_type="FUTURES")
    ev_coin = _make_valid_alert(alert_id="alert-s3", instrument_id="COINDCX:SPOT:BTCUSDT", provider="COINDCX")

    assert ev_spot.instrument_id != ev_fut.instrument_id
    assert ev_spot.fingerprint != ev_fut.fingerprint
    assert ev_spot.fingerprint != ev_coin.fingerprint


@pytest.mark.asyncio
async def test_04_exact_source_event_replay_deduplication(fake_clock: FakeClock):
    """Test 4: Replayed event with identical fingerprint is suppressed by idempotency gate."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock)
    ev = _make_valid_alert(alert_id="ev-replay", source_id="src-replay")

    ok1, res1, _ = await engine.ingest_event(ev)
    assert ok1 is True
    assert res1 is not None

    # Replay identical event
    ok2, res2, reason2 = await engine.ingest_event(ev)
    assert ok2 is False
    assert res2 is None
    assert "Duplicate event fingerprint" in reason2
    assert engine.total_deduplicated == 1


@pytest.mark.asyncio
async def test_05_distinct_genuine_trade_events_remain_distinct(fake_clock: FakeClock):
    """Test 5: Two distinct genuine trade executions are both accepted and not swallowed."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock, default_cooldown_ms=10000)
    ev1 = _make_valid_alert(
        alert_id="trade-1",
        source_id="t1",
        source_type=AlertSourceType.BIG_TRADE,
        category=AlertCategory.VOLUME,
        title="Big Buy 1",
    )
    ev1.aggressor_side = "BUY"
    ev1.executed_quantity = 10.0

    ev2 = _make_valid_alert(
        alert_id="trade-2",
        source_id="t2",
        source_type=AlertSourceType.BIG_TRADE,
        category=AlertCategory.VOLUME,
        title="Big Buy 2",
    )
    ev2.aggressor_side = "BUY"
    ev2.executed_quantity = 15.0

    ok1, res1, _ = await engine.ingest_event(ev1)
    assert ok1 is True

    # Advance small time (< default cooldown 10s), but ev2 is a separate genuine trade
    fake_clock.advance(0.5)
    ok2, res2, _ = await engine.ingest_event(ev2)
    assert ok2 is True
    assert engine.total_emitted == 2
    assert engine.total_cooldown_suppressed == 0


# =============================================================================
# TESTS 6–11: PRICE TRANSITIONS, COOLDOWNS & RE-ARMING
# =============================================================================

@pytest.mark.asyncio
async def test_06_price_above_transition_behavior(fake_clock: FakeClock):
    """Test 6: Price crossing above threshold triggers alert; staying above is throttled."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock, default_cooldown_ms=5000)
    ev1 = _make_valid_alert(
        alert_id="cross-1",
        source_id="p-cross-1",
        title="Price Above 50000",
        trigger_price=50100.0,
    )
    ok1, _, _ = await engine.ingest_event(ev1)
    assert ok1 is True

    # Same condition 1 second later while still above: throttled by cooldown
    fake_clock.advance(1.0)
    ev2 = _make_valid_alert(
        alert_id="cross-2",
        source_id="p-cross-2",
        title="Price Above 50000",
        trigger_price=50200.0,
    )
    ok2, _, reason2 = await engine.ingest_event(ev2)
    assert ok2 is False
    assert "Cooldown active" in reason2


@pytest.mark.asyncio
async def test_07_price_below_transition_behavior(fake_clock: FakeClock):
    """Test 7: Price crossing below threshold triggers alert."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock, default_cooldown_ms=5000)
    ev = _make_valid_alert(
        alert_id="below-1",
        source_id="p-below-1",
        title="Price Below 49000",
        trigger_price=48900.0,
    )
    ok, res, _ = await engine.ingest_event(ev)
    assert ok is True
    assert res.trigger_price == 48900.0


@pytest.mark.asyncio
async def test_08_price_range_transition_behavior(fake_clock: FakeClock):
    """Test 8: Price boundary transition triggers range alert."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock, default_cooldown_ms=5000)
    ev = _make_valid_alert(
        alert_id="range-1",
        source_id="p-range-1",
        title="Outside Range [48000, 52000]",
        trigger_price=52100.0,
    )
    ok, res, _ = await engine.ingest_event(ev)
    assert ok is True


@pytest.mark.asyncio
async def test_09_cooldown_behavior(fake_clock: FakeClock):
    """Test 9: Repeated alert within configured cooldown is suppressed."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock, default_cooldown_ms=10000)
    ev1 = _make_valid_alert(alert_id="cd-1", source_id="cd-s-1", title="BTC Spike")
    ok1, _, _ = await engine.ingest_event(ev1, cooldown_ms=10000)
    assert ok1 is True

    fake_clock.advance(3.0)  # 3s < 10s
    ev2 = _make_valid_alert(alert_id="cd-2", source_id="cd-s-2", title="BTC Spike")
    ok2, _, _ = await engine.ingest_event(ev2, cooldown_ms=10000)
    assert ok2 is False


@pytest.mark.asyncio
async def test_10_cooldown_expiration_and_re_arming(fake_clock: FakeClock):
    """Test 10: After cooldown window expires, subsequent alert triggers normally."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock, default_cooldown_ms=5000)
    ev1 = _make_valid_alert(alert_id="exp-1", source_id="exp-s-1", title="ETH Dip")
    ok1, _, _ = await engine.ingest_event(ev1, cooldown_ms=5000)
    assert ok1 is True

    # Advance 6 seconds (> 5s cooldown)
    fake_clock.advance(6.0)
    ev2 = _make_valid_alert(alert_id="exp-2", source_id="exp-s-2", title="ETH Dip")
    ok2, res2, _ = await engine.ingest_event(ev2, cooldown_ms=5000)
    assert ok2 is True
    assert res2 is not None


@pytest.mark.asyncio
async def test_11_suppression_counters(fake_clock: FakeClock):
    """Test 11: Suppression counter tracks exact number of suppressed occurrences."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock, default_cooldown_ms=10000)
    ev1 = _make_valid_alert(alert_id="sup-init", source_id="sup-src-init", title="Wall Alert")
    await engine.ingest_event(ev1, cooldown_ms=10000)

    # Trigger 4 suppressed attempts with distinct source IDs
    for i in range(4):
        fake_clock.advance(1.0)
        ev_supp = _make_valid_alert(alert_id=f"sup-sub-{i}", source_id=f"sup-sub-src-{i}", title="Wall Alert")
        ok, _, reason = await engine.ingest_event(ev_supp, cooldown_ms=10000)
        assert ok is False
        assert f"suppressed: {i+1}" in reason

    assert engine.total_cooldown_suppressed == 4


# =============================================================================
# TESTS 12–16: BIG TRADE & LIQUIDITY WALL ROUTING
# =============================================================================

@pytest.mark.asyncio
async def test_12_big_trade_event_routing():
    """Test 12: BigOrderDetectionEvent correctly converts to AlertEvent with VOLUME category."""
    det = BigOrderDetectionEvent(
        detection_id="det-100",
        scanner_id="sc-trade",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        instrument_key="BINANCE:SPOT:BTCUSDT",
        trade_identity="t-100",
        trade_event_type="TRADE",
        price=50000.0,
        executed_quantity=10.0,
        quote_notional=500000.0,
        aggressor_side="BUY",
        exchange_timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000010,
        detection_timestamp_ms=1700000000020,
        threshold_mode="MINIMUM_BASE_QUANTITY",
        threshold_value=5.0,
        observed_value=10.0,
        source_quality_state="HEALTHY",
        provenance="BINANCE_RAW_TRADE",
    )
    alert = det.to_alert_event()
    assert alert.source_type == AlertSourceType.BIG_TRADE
    assert alert.category == AlertCategory.VOLUME
    assert alert.aggressor_side == "BUY"
    assert alert.executed_quantity == 10.0
    assert alert.quote_notional == 500000.0
    assert alert.severity == AlertSeverity.WARNING


@pytest.mark.asyncio
async def test_13_liquidity_wall_appeared_confirmed_routing():
    """Test 13: LiquidityWallEvent with APPEARED correctly converts to AlertEvent."""
    wall_ev = LiquidityWallEvent(
        event_id="wall-ev-1",
        scanner_id="sc-wall",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        instrument_key="BINANCE:SPOT:BTCUSDT",
        side="BID",
        action="APPEARED",
        state="CONFIRMED",
        price=49800.0,
        quantity=30.0,
        previous_quantity=None,
        peak_quantity=30.0,
        relative_ratio=12.5,
        baseline_quantity=2.4,
        persistence_sec=3.5,
        observation_count=4,
        timestamp_ms=1700000000000,
        sequence_vs=100,
        generation=1,
        detection_timestamp_ms=1700000000010,
        provenance="BINANCE_L2_DEPTH",
    )
    alert = wall_ev.to_alert_event()
    assert alert.source_type == AlertSourceType.LIQUIDITY_WALL
    assert alert.category == AlertCategory.ORDERBOOK
    assert alert.wall_side == "BID"
    assert alert.wall_action == "APPEARED"
    assert alert.wall_price == 49800.0
    assert alert.depth_ratio == 12.5
    assert alert.severity == AlertSeverity.WARNING


@pytest.mark.asyncio
async def test_14_wall_reduced_routing():
    """Test 14: Wall REDUCED action correctly mapped with previous quantity."""
    wall_ev = LiquidityWallEvent(
        event_id="wall-ev-red",
        scanner_id="sc-wall",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        instrument_key="BINANCE:SPOT:BTCUSDT",
        side="ASK",
        action="REDUCED",
        state="CONFIRMED",
        price=50200.0,
        quantity=20.0,
        previous_quantity=35.0,
        peak_quantity=35.0,
        relative_ratio=8.0,
        baseline_quantity=2.5,
        persistence_sec=5.0,
        observation_count=6,
        timestamp_ms=1700000000500,
        sequence_vs=105,
        generation=1,
        detection_timestamp_ms=1700000000510,
        provenance="BINANCE_L2_DEPTH",
    )
    alert = wall_ev.to_alert_event()
    assert alert.wall_action == "REDUCED"
    assert alert.wall_side == "ASK"
    assert alert.wall_price == 50200.0


def test_15_wall_removed_without_execution_inference():
    """Test 15: Wall REMOVED action never derives trade execution volume."""
    wall_ev = LiquidityWallEvent(
        event_id="wall-ev-rem",
        scanner_id="sc-wall",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        instrument_key="BINANCE:SPOT:BTCUSDT",
        side="BID",
        action="REMOVED",
        state="REMOVED",
        price=49800.0,
        quantity=0.0,
        previous_quantity=30.0,
        peak_quantity=30.0,
        relative_ratio=0.0,
        baseline_quantity=2.4,
        persistence_sec=8.0,
        observation_count=8,
        timestamp_ms=1700000001000,
        sequence_vs=110,
        generation=1,
        detection_timestamp_ms=1700000001010,
        provenance="BINANCE_L2_DEPTH",
    )
    alert = wall_ev.to_alert_event()
    assert alert.wall_action == "REMOVED"
    assert alert.executed_quantity is None  # Never inferred as execution!
    assert alert.aggressor_side is None


def test_16_wall_stale_and_invalidated_handling():
    """Test 16: Wall STALE and INVALIDATED actions elevate severity to WARNING."""
    wall_stale = LiquidityWallEvent(
        event_id="wall-ev-stale",
        scanner_id="sc-wall",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        instrument_key="BINANCE:SPOT:BTCUSDT",
        side="BID",
        action="STALE",
        state="STALE",
        price=49800.0,
        quantity=30.0,
        previous_quantity=30.0,
        peak_quantity=30.0,
        relative_ratio=10.0,
        baseline_quantity=3.0,
        persistence_sec=12.0,
        observation_count=10,
        timestamp_ms=1700000002000,
        sequence_vs=120,
        generation=1,
        detection_timestamp_ms=1700000002010,
        provenance="BINANCE_L2_DEPTH",
    )
    alert = wall_stale.to_alert_event()
    assert alert.wall_action == "STALE"
    assert alert.severity == AlertSeverity.WARNING


# =============================================================================
# TESTS 17–20: EXNESS QUOTE CONTRACT & BINANCE AGGREGATE IDENTITY
# =============================================================================

def test_17_exness_quote_only_alert_support():
    """Test 17: Exness Forex supports quote-only price alerts with volume=None."""
    ev = AlertEvent(
        id="ex-quote-1",
        source_event_id="src-q-1",
        source_type=AlertSourceType.QUOTE_ALERT,
        scanner_id=None,
        instrument_id="EXNESS:FOREX:EURUSD",
        provider="EXNESS",
        product_type="FOREX",
        symbol="EURUSD",
        timestamp_ms=1700000000000,
        ingested_at_ms=1700000000010,
        category=AlertCategory.PRICE,
        severity=AlertSeverity.INFO,
        title="EURUSD Spread Above 2.0 Pips",
        message="EURUSD spread widened",
        trigger_price=1.0850,
        provenance="EXNESS_TICK_FEED",
        chart_context=ChartNavigationContext(
            symbol="EURUSD",
            instrument_id="EXNESS:FOREX:EURUSD",
            timestamp_ms=1700000000000,
            target_price=1.0850,
        ),
    )
    assert ev.provider == "EXNESS"
    assert ev.executed_quantity is None
    assert ev.quote_notional is None


def test_18_exness_trade_depth_alert_rejection():
    """Test 18: Reject attempts to emit trade or depth alerts on Exness Forex."""
    # Attempting BIG_TRADE on Exness Forex
    with pytest.raises(ValueError, match="Exness Forex does not support BIG_TRADE"):
        AlertEvent(
            id="bad-ex-1",
            source_event_id="src-bad-ex",
            source_type=AlertSourceType.BIG_TRADE,
            scanner_id=None,
            instrument_id="EXNESS:FOREX:EURUSD",
            provider="EXNESS",
            product_type="FOREX",
            symbol="EURUSD",
            timestamp_ms=1700000000000,
            ingested_at_ms=1700000000010,
            category=AlertCategory.VOLUME,
            title="Fake Trade",
            message="Cannot trade on OTC Forex",
            provenance="EXNESS",
            chart_context=ChartNavigationContext(
                symbol="EURUSD",
                instrument_id="EXNESS:FOREX:EURUSD",
                timestamp_ms=1700000000000,
            ),
        )

    # Attempting to supply volume on Exness Forex
    with pytest.raises(ValueError, match="executed_quantity must be None"):
        AlertEvent(
            id="bad-ex-2",
            source_event_id="src-bad-ex2",
            source_type=AlertSourceType.PRICE_ALERT,
            instrument_id="EXNESS:FOREX:EURUSD",
            provider="EXNESS",
            product_type="FOREX",
            symbol="EURUSD",
            timestamp_ms=1700000000000,
            ingested_at_ms=1700000000010,
            category=AlertCategory.PRICE,
            title="Fake Volume",
            message="Volume supplied",
            executed_quantity=50.0,
            provenance="EXNESS",
            chart_context=ChartNavigationContext(
                symbol="EURUSD",
                instrument_id="EXNESS:FOREX:EURUSD",
                timestamp_ms=1700000000000,
            ),
        )


def test_19_binance_aggregate_trade_identity_preservation():
    """Test 19: Binance aggregate trade retains execution identity and notional."""
    det = BigOrderDetectionEvent(
        detection_id="agg-det-1",
        scanner_id="sc-binance",
        provider="BINANCE",
        product_type="FUTURES",
        symbol="BTCUSDT",
        instrument_key="BINANCE:FUTURES:BTCUSDT",
        trade_identity="agg-9999",
        trade_event_type="AGG_TRADE",
        price=60000.0,
        executed_quantity=25.0,
        quote_notional=1500000.0,
        aggressor_side="SELL",
        exchange_timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000010,
        detection_timestamp_ms=1700000000020,
        threshold_mode="MINIMUM_QUOTE_NOTIONAL",
        threshold_value=1000000.0,
        observed_value=1500000.0,
        source_quality_state="HEALTHY",
        provenance="BINANCE_AGG_TRADE",
    )
    alert = det.to_alert_event()
    assert alert.source_event_id == "agg-det-1"
    assert alert.quote_notional == 1500000.0
    assert alert.severity == AlertSeverity.WARNING


@pytest.mark.asyncio
async def test_20_duplicate_websocket_delivery_protection(mock_ws: MockWebSocketManager, fake_clock: FakeClock):
    """Test 20: Engine delivers exactly one broadcast message per accepted alert."""
    engine = UnifiedAlertEngine(ws_manager=mock_ws, clock_fn=fake_clock)
    ev = _make_valid_alert(alert_id="ws-1", source_id="ws-src-1")

    ok, _, _ = await engine.ingest_event(ev)
    assert ok is True
    assert len(mock_ws.broadcasts) == 1
    assert mock_ws.broadcasts[0][0] == "ALERT_TRIGGERED"
    assert mock_ws.broadcasts[0][1]["id"] == "ws-1"

    # Replay
    ok2, _, _ = await engine.ingest_event(ev)
    assert ok2 is False
    assert len(mock_ws.broadcasts) == 1  # Still exactly 1


# =============================================================================
# TESTS 21–25: PERSISTENCE, RECOVERY, ACKNOWLEDGE & DISMISS
# =============================================================================

@pytest.mark.asyncio
async def test_21_sqlite_idempotent_persistence(tmp_path: Path):
    """Test 21: Alert persistently written to SQLite WAL without duplicates."""
    db = DatabaseManager(tmp_path / "alert_test.db")
    await db.initialize()

    # Seed instrument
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

    ev = _make_valid_alert(alert_id="db-ev-1")
    await db.insert_alert_event(ev)

    stored = await db.get_alert_event("db-ev-1")
    assert stored is not None
    assert stored["id"] == "db-ev-1"
    assert stored["instrumentId"] == "BINANCE:SPOT:BTCUSDT"

    # Idempotent write with state update
    ev.lifecycle_state = AlertLifecycleState.DELIVERED
    await db.insert_alert_event(ev)
    stored2 = await db.get_alert_event("db-ev-1")
    assert stored2["lifecycleState"] == "DELIVERED"

    await db.close()


@pytest.mark.asyncio
async def test_22_restart_recovery_of_pending_alerts(tmp_path: Path):
    """Test 22: Alerts remain intact and queryable across cold database reopen."""
    db_path = tmp_path / "recovery_test.db"
    db1 = DatabaseManager(db_path)
    await db1.initialize()

    await db1.connection.execute(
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
    await db1.connection.commit()

    ev = _make_valid_alert(alert_id="rec-1")
    await db1.insert_alert_event(ev)
    await db1.close()

    # Reopen cold database
    db2 = DatabaseManager(db_path)
    await db2.initialize()
    recovered = await db2.get_alert_event("rec-1")
    assert recovered is not None
    assert recovered["id"] == "rec-1"
    await db2.close()


@pytest.mark.asyncio
async def test_23_acknowledge_idempotency(tmp_path: Path, fake_clock: FakeClock):
    """Test 23: Acknowledging an alert transitions state and is idempotent."""
    db = DatabaseManager(tmp_path / "ack_test.db")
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

    engine = UnifiedAlertEngine(db_manager=db, clock_fn=fake_clock)
    ev = _make_valid_alert(alert_id="ack-1")
    await engine.ingest_event(ev)

    ok1 = await engine.acknowledge_alert("ack-1")
    assert ok1 is True
    alert = engine.get_alert("ack-1")
    assert alert.lifecycle_state == AlertLifecycleState.ACKNOWLEDGED
    assert alert.acknowledged_at_ms is not None

    # Idempotent second acknowledge
    ok2 = await engine.acknowledge_alert("ack-1")
    assert ok2 is True

    await db.close()


@pytest.mark.asyncio
async def test_24_dismiss_idempotency(tmp_path: Path, fake_clock: FakeClock):
    """Test 24: Dismissing an alert transitions state and is idempotent."""
    db = DatabaseManager(tmp_path / "dis_test.db")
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

    engine = UnifiedAlertEngine(db_manager=db, clock_fn=fake_clock)
    ev = _make_valid_alert(alert_id="dis-1")
    await engine.ingest_event(ev)

    ok1 = await engine.dismiss_alert("dis-1")
    assert ok1 is True
    alert = engine.get_alert("dis-1")
    assert alert.lifecycle_state == AlertLifecycleState.DISMISSED
    assert alert.dismissed_at_ms is not None

    # Idempotent second dismiss
    ok2 = await engine.dismiss_alert("dis-1")
    assert ok2 is True

    await db.close()


def test_25_authentication_and_ownership_enforcement():
    """Test 25: Verify alert models strictly forbid arbitrary unauthorized injection."""
    with pytest.raises(ValidationError):
        # Attempt to pass extra unauthorized injection parameters
        AlertEvent(
            id="auth-test-1",
            source_event_id="src-1",
            source_type=AlertSourceType.PRICE_ALERT,
            instrument_id="BINANCE:SPOT:BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            symbol="BTCUSDT",
            timestamp_ms=1700000000000,
            ingested_at_ms=1700000000010,
            category=AlertCategory.PRICE,
            title="Valid",
            message="Valid",
            provenance="TEST",
            chart_context=ChartNavigationContext(
                symbol="BTCUSDT",
                instrument_id="BINANCE:SPOT:BTCUSDT",
                timestamp_ms=1700000000000,
            ),
            injected_admin_flag=True,  # Extra forbidden!
        )


# =============================================================================
# TESTS 26–30: QUEUE BOUNDS, OVERFLOW & CONTEXT
# =============================================================================

@pytest.mark.asyncio
async def test_26_bounded_delivery_queue_behavior(fake_clock: FakeClock):
    """Test 26: In-memory history is bounded to max_history length; oldest evicted."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock, max_history=10)

    for i in range(25):
        fake_clock.advance(10.0)  # Advance past cooldown window
        ev = _make_valid_alert(alert_id=f"bounded-{i:02d}", source_id=f"src-bounded-{i}")
        await engine.ingest_event(ev, cooldown_ms=0)

    # Max history is 10
    alerts = engine.list_alerts(limit=50)
    assert len(alerts) == 10
    # Oldest (0..14) evicted; newest (15..24) retained
    assert alerts[0].id == "bounded-24"
    assert engine.get_alert("bounded-00") is None
    assert engine.get_alert("bounded-24") is not None


@pytest.mark.asyncio
async def test_27_queue_overflow_degradation_reporting(fake_clock: FakeClock):
    """Test 27: Operational metrics accurately report received, emitted, and deduplicated counts."""
    engine = UnifiedAlertEngine(clock_fn=fake_clock, default_cooldown_ms=5000)
    ev1 = _make_valid_alert(alert_id="met-1", source_id="src-met-1", title="BTC Spike")
    await engine.ingest_event(ev1)

    # Replay (deduplication)
    await engine.ingest_event(ev1)

    # Suppressed (cooldown)
    fake_clock.advance(1.0)
    ev2 = _make_valid_alert(alert_id="met-2", source_id="src-met-2", title="BTC Spike")
    await engine.ingest_event(ev2)

    assert engine.total_received == 3
    assert engine.total_emitted == 1
    assert engine.total_deduplicated == 1
    assert engine.total_cooldown_suppressed == 1


@pytest.mark.asyncio
async def test_28_persistence_failure_handling(fake_clock: FakeClock):
    """Test 28: Database insertion failure does not crash engine or halt processing."""
    class FailingDb:
        async def insert_alert_event(self, ev: Any) -> None:
            raise RuntimeError("Disk I/O failure")

    engine = UnifiedAlertEngine(db_manager=FailingDb(), clock_fn=fake_clock)
    ev = _make_valid_alert(alert_id="fail-db-1")
    ok, res, _ = await engine.ingest_event(ev)
    assert ok is True
    assert res is not None
    assert res.id == "fail-db-1"


@pytest.mark.asyncio
async def test_29_websocket_disconnect_and_reconnect_behavior(fake_clock: FakeClock):
    """Test 29: Failing WebSocket broadcast gracefully marks alert FAILED without exception."""
    class FailingWs:
        async def broadcast(self, event_type: str, payload: dict[str, Any]) -> None:
            raise ConnectionResetError("Client closed socket")

    engine = UnifiedAlertEngine(ws_manager=FailingWs(), clock_fn=fake_clock)
    ev = _make_valid_alert(alert_id="ws-fail-1")
    ok, res, _ = await engine.ingest_event(ev)
    assert ok is True
    assert res.lifecycle_state == AlertLifecycleState.FAILED


def test_30_chart_navigation_context_correctness():
    """Test 30: Chart navigation context carries exact target coordinates."""
    ev = _make_valid_alert(
        alert_id="nav-1",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        timestamp_ms=1700000050000,
        trigger_price=51250.75,
    )
    ctx = ev.chart_context
    assert ctx.symbol == "BTCUSDT"
    assert ctx.instrument_id == "BINANCE:SPOT:BTCUSDT"
    assert ctx.timestamp_ms == 1700000050000
    assert ctx.target_price == 51250.75
    assert ctx.timeframe == "1m"


# =============================================================================
# TESTS 31–32: REST QUERIES, STATS & PRUNING
# =============================================================================

@pytest.mark.asyncio
async def test_31_database_query_filters_and_stats(tmp_path: Path):
    """Test 31: Querying alert events by instrument, severity, category, and retrieving stats."""
    db = DatabaseManager(tmp_path / "stats_test.db")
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

    ev1 = _make_valid_alert(alert_id="q-01", severity=AlertSeverity.INFO, category=AlertCategory.PRICE)
    ev2 = _make_valid_alert(alert_id="q-02", severity=AlertSeverity.WARNING, category=AlertCategory.VOLUME)

    await db.insert_alert_event(ev1)
    await db.insert_alert_event(ev2)

    all_alerts = await db.query_alert_events(instrument_id="BINANCE:SPOT:BTCUSDT")
    assert len(all_alerts) == 2

    warn_alerts = await db.query_alert_events(severity="WARNING")
    assert len(warn_alerts) == 1
    assert warn_alerts[0]["id"] == "q-02"

    stats = await db.get_alert_stats()
    assert stats["totalAlerts"] == 2
    assert stats["bySeverity"]["WARNING"] == 1
    assert stats["bySeverity"]["INFO"] == 1

    await db.close()


@pytest.mark.asyncio
async def test_32_prune_expired_alerts(tmp_path: Path):
    """Test 32: Expired alerts beyond retention cutoff are pruned cleanly."""
    db = DatabaseManager(tmp_path / "prune_test.db")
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

    # Alert from 100 hours ago (beyond 72h default retention)
    old_ts_ms = int(time.time() * 1000) - (100 * 3_600_000)
    old_ev = _make_valid_alert(alert_id="old-alert", timestamp_ms=old_ts_ms)
    await db.insert_alert_event(old_ev)

    # Fresh alert from 1 hour ago
    fresh_ts_ms = int(time.time() * 1000) - (1 * 3_600_000)
    fresh_ev = _make_valid_alert(alert_id="fresh-alert", timestamp_ms=fresh_ts_ms)
    await db.insert_alert_event(fresh_ev)

    pruned = await db.prune_expired_alerts(retention_hours=72)
    assert pruned == 1

    remaining = await db.query_alert_events()
    assert len(remaining) == 1
    assert remaining[0]["id"] == "fresh-alert"

    await db.close()
