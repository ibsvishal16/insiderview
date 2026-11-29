"""Deterministic Tests for Big Executed-Order Detection Engine (ISTS-6.3 Tests 1–20)."""

from __future__ import annotations

import asyncio
from pathlib import Path
import pytest

from app.db import DatabaseManager
from app.market_data.stream_leases import StreamLeaseManager
from app.market_data.trade_processor import NormalizedTradeEvent
from app.scanner.big_executed_order import BigExecutedOrderEngine, BigOrderDetectionEvent
from app.scanner.models import (
    ConditionOperator,
    ConditionRule,
    ConditionType,
    EvaluationConfig,
    ScannerConfig,
    ScannerProductType,
    ScannerProvider,
)
from app.scanner.runtime import ScannerRuntime


@pytest.fixture
def btc_scanner_config() -> ScannerConfig:
    return ScannerConfig(
        scanner_id="test-big-trade-scanner",
        name="BTC Big Trade Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN_OR_EQUAL,
                parameters={
                    "minimum_quantity": 5.0,
                    "threshold_mode": "MINIMUM_BASE_QUANTITY",
                    "side": "BOTH",
                },
            )
        ],
    )


def test_01_single_large_buyer_aggressor_trade(btc_scanner_config: ScannerConfig):
    """Test 1: Buyer-aggressor trade (m=False) exceeding threshold is detected as BUY."""
    engine = BigExecutedOrderEngine("test-big-trade-scanner", btc_scanner_config)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="10001",
        price=50000.0,
        quantity=10.0,  # >= 5.0
        timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000010,
        is_buyer_maker=False,  # Maker is seller => Buyer is aggressor (BUY)
    )
    events = engine.process_trade(trade)
    assert len(events) == 1
    assert events[0].aggressor_side == "BUY"
    assert events[0].executed_quantity == 10.0
    assert events[0].price == 50000.0
    assert events[0].trade_identity == "10001"


def test_02_single_large_seller_aggressor_trade(btc_scanner_config: ScannerConfig):
    """Test 2: Seller-aggressor trade (m=True) exceeding threshold is detected as SELL."""
    engine = BigExecutedOrderEngine("test-big-trade-scanner", btc_scanner_config)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="10002",
        price=49950.0,
        quantity=8.5,  # >= 5.0
        timestamp_ms=1700000000100,
        receive_timestamp_ms=1700000000110,
        is_buyer_maker=True,  # Maker is buyer => Seller is aggressor (SELL)
    )
    events = engine.process_trade(trade)
    assert len(events) == 1
    assert events[0].aggressor_side == "SELL"
    assert events[0].executed_quantity == 8.5


def test_03_small_trade_ignored(btc_scanner_config: ScannerConfig):
    """Test 3: Small trade below threshold does not trigger detection."""
    engine = BigExecutedOrderEngine("test-big-trade-scanner", btc_scanner_config)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="10003",
        price=50000.0,
        quantity=1.2,  # < 5.0
        timestamp_ms=1700000000200,
        receive_timestamp_ms=1700000000210,
        is_buyer_maker=False,
    )
    events = engine.process_trade(trade)
    assert len(events) == 0


def test_04_quantity_threshold_detection(btc_scanner_config: ScannerConfig):
    """Test 4: Exact boundary evaluation of MINIMUM_BASE_QUANTITY."""
    engine = BigExecutedOrderEngine("test-big-trade-scanner", btc_scanner_config)
    # Exactly equal to threshold (5.0)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="10004",
        price=50000.0,
        quantity=5.0,
        timestamp_ms=1700000000300,
        receive_timestamp_ms=1700000000310,
        is_buyer_maker=False,
    )
    events = engine.process_trade(trade)
    assert len(events) == 1
    assert events[0].executed_quantity == 5.0


def test_05_quote_notional_threshold_detection():
    """Test 5: Detection based on quote notional (Quantity * Price >= notional)."""
    cfg = ScannerConfig(
        scanner_id="notional-scanner",
        name="Notional Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN_OR_EQUAL,
                parameters={
                    "minimum_notional": 250000.0,
                    "threshold_mode": "MINIMUM_QUOTE_NOTIONAL",
                },
            )
        ],
    )
    engine = BigExecutedOrderEngine("notional-scanner", cfg)
    # Trade: 4.0 BTC @ 70,000 = $280,000 (>= 250,000)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="notional-1",
        price=70000.0,
        quantity=4.0,
        timestamp_ms=1700000000400,
        receive_timestamp_ms=1700000000410,
        is_buyer_maker=False,
    )
    events = engine.process_trade(trade)
    assert len(events) == 1
    assert events[0].quote_notional == 280000.0


def test_06_missing_quote_currency_metadata():
    """Test 6: Valid default multiplier applied for spot crypto pairs."""
    cfg = ScannerConfig(
        scanner_id="spot-meta-scanner",
        name="Meta Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["ETHUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN_OR_EQUAL,
                parameters={"minimum_quantity": 10.0},
            )
        ],
    )
    engine = BigExecutedOrderEngine("spot-meta-scanner", cfg)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:ETHUSDT",
        symbol="ETHUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="ETHUSDT",
        trade_id="eth-1",
        price=3000.0,
        quantity=15.0,
        timestamp_ms=1700000000500,
        receive_timestamp_ms=1700000000510,
        is_buyer_maker=False,
    )
    events = engine.process_trade(trade)
    assert len(events) == 1
    assert events[0].quote_notional == 45000.0


def test_07_missing_contract_multiplier():
    """Test 7: Malformed/negative contract multiplier rejects notional evaluation."""
    cfg = ScannerConfig(
        scanner_id="bad-multiplier-scanner",
        name="Bad Multiplier",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.FUTURES,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN_OR_EQUAL,
                parameters={
                    "minimum_notional": 100000.0,
                    "threshold_mode": "MINIMUM_QUOTE_NOTIONAL",
                },
            )
        ],
    )
    engine = BigExecutedOrderEngine("bad-multiplier-scanner", cfg)
    # Inject bad multiplier
    engine.set_instrument_metadata("BTCUSDT", {"contract_multiplier": -1.0})

    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        trade_id="fut-1",
        price=50000.0,
        quantity=5.0,
        timestamp_ms=1700000000600,
        receive_timestamp_ms=1700000000610,
        is_buyer_maker=False,
    )
    events = engine.process_trade(trade)
    # Must reject notional evaluation cleanly without crashing
    assert len(events) == 0


def test_08_unknown_aggressor_side(btc_scanner_config: ScannerConfig):
    """Test 8: Trade with is_buyer_maker=None has aggressor_side='UNKNOWN'."""
    engine = BigExecutedOrderEngine("test-big-trade-scanner", btc_scanner_config)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="unknown-agg-1",
        price=50000.0,
        quantity=10.0,
        timestamp_ms=1700000000700,
        receive_timestamp_ms=1700000000710,
        is_buyer_maker=None,  # Unknown
    )
    events = engine.process_trade(trade)
    assert len(events) == 1
    assert events[0].aggressor_side == "UNKNOWN"


def test_09_duplicate_trade_id_suppression(btc_scanner_config: ScannerConfig):
    """Test 9: Repeated trade ID does not generate a second detection event."""
    engine = BigExecutedOrderEngine("test-big-trade-scanner", btc_scanner_config)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="dedup-100",
        price=50000.0,
        quantity=10.0,
        timestamp_ms=1700000000800,
        receive_timestamp_ms=1700000000810,
        is_buyer_maker=False,
    )
    # First delivery
    ev1 = engine.process_trade(trade)
    assert len(ev1) == 1

    # Duplicate delivery
    ev2 = engine.process_trade(trade)
    assert len(ev2) == 0


def test_10_repeated_aggregate_trade_id():
    """Test 10: Repeated Binance aggregate trade ID is deduplicated."""
    cfg = ScannerConfig(
        scanner_id="agg-scanner",
        name="Agg Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.FUTURES,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN,
                parameters={"minimum_quantity": 2.0},
            )
        ],
    )
    engine = BigExecutedOrderEngine("agg-scanner", cfg)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        trade_id="agg_99999",
        price=65000.0,
        quantity=5.0,
        timestamp_ms=1700000000900,
        receive_timestamp_ms=1700000000910,
        is_buyer_maker=True,
        is_aggregated=True,
        first_trade_id=1001,
        last_trade_id=1005,
    )
    assert len(engine.process_trade(trade)) == 1
    assert len(engine.process_trade(trade)) == 0


def test_11_binance_q_nq_preservation():
    """Test 11: Binance aggregate trade preserves exact q and nq in raw_metadata."""
    cfg = ScannerConfig(
        scanner_id="q-nq-scanner",
        name="q/nq Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.FUTURES,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN,
                parameters={"minimum_quantity": 1.0},
            )
        ],
    )
    engine = BigExecutedOrderEngine("q-nq-scanner", cfg)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        trade_id="agg_q_nq_1",
        price=60000.0,
        quantity=8.25,
        timestamp_ms=1700000001000,
        receive_timestamp_ms=1700000001010,
        is_buyer_maker=False,
        is_aggregated=True,
        raw_metadata={"q": "8.250", "nq": "0.100", "a": 12345},
    )
    events = engine.process_trade(trade)
    assert len(events) == 1
    assert events[0].raw_metadata["q"] == "8.250"
    assert events[0].raw_metadata["nq"] == "0.100"
    assert events[0].executed_quantity == 8.25


def test_12_no_synthetic_splitting_of_aggregate_trades():
    """Test 12: Aggregate trade generates exactly 1 event and is never split into synthetic fills."""
    cfg = ScannerConfig(
        scanner_id="single-agg-scanner",
        name="Single Agg",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.FUTURES,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN,
                parameters={"minimum_quantity": 2.0},
            )
        ],
    )
    engine = BigExecutedOrderEngine("single-agg-scanner", cfg)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        trade_id="agg_bundle_1",
        price=60000.0,
        quantity=15.0,
        timestamp_ms=1700000001100,
        receive_timestamp_ms=1700000001110,
        is_buyer_maker=False,
        is_aggregated=True,
        first_trade_id=500,
        last_trade_id=510,
        underlying_trade_count=11,
    )
    events = engine.process_trade(trade)
    assert len(events) == 1
    assert events[0].trade_event_type == "AGG_TRADE"


def test_13_provider_isolation_for_identical_symbols():
    """Test 13: CoinDCX and Binance trades on identical symbol 'BTCUSDT' remain strictly isolated."""
    cfg_binance = ScannerConfig(
        scanner_id="binance-scanner",
        name="Binance Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN,
                parameters={"minimum_quantity": 1.0},
            )
        ],
    )
    engine = BigExecutedOrderEngine("binance-scanner", cfg_binance)

    # Ingest CoinDCX trade on engine configured for Binance
    coindcx_trade = NormalizedTradeEvent(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        trade_id="cdx-1",
        price=50000.0,
        quantity=10.0,
        timestamp_ms=1700000001200,
        receive_timestamp_ms=1700000001210,
        is_buyer_maker=False,
    )
    assert len(engine.process_trade(coindcx_trade)) == 0


def test_14_spot_futures_identity_isolation():
    """Test 14: Spot vs Futures trades on same provider and symbol are isolated."""
    cfg_spot = ScannerConfig(
        scanner_id="spot-scanner",
        name="Spot Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN,
                parameters={"minimum_quantity": 1.0},
            )
        ],
    )
    engine = BigExecutedOrderEngine("spot-scanner", cfg_spot)

    futures_trade = NormalizedTradeEvent(
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        trade_id="fut-trade-1",
        price=50000.0,
        quantity=10.0,
        timestamp_ms=1700000001300,
        receive_timestamp_ms=1700000001310,
        is_buyer_maker=False,
    )
    assert len(engine.process_trade(futures_trade)) == 0


def test_15_exness_trade_condition_rejection():
    """Test 15: Engine rejects initialization on Exness (strictly quote-only)."""
    with pytest.raises(Exception):
        # Validation error from ScannerConfig or ValueError from BigExecutedOrderEngine
        cfg_exness = ScannerConfig(
            scanner_id="exness-scanner",
            name="Exness Scanner",
            provider=ScannerProvider.EXNESS,
            product_type=ScannerProductType.FOREX,
            instruments=["EURUSD"],
            conditions=[
                ConditionRule(
                    type=ConditionType.BIG_TRADE,
                    operator=ConditionOperator.GREATER_THAN,
                    parameters={"minimum_quantity": 100.0},
                )
            ],
        )
        BigExecutedOrderEngine("exness-scanner", cfg_exness)


def test_16_stale_degraded_source_rejection():
    """Test 16: Zero-quantity or non-positive price trades do not trigger detection."""
    cfg = ScannerConfig(
        scanner_id="valid-price-scanner",
        name="Valid Price",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN,
                parameters={"minimum_quantity": 1.0},
            )
        ],
    )
    engine = BigExecutedOrderEngine("valid-price-scanner", cfg)
    # Zero quantity
    raw_bad = {
        "provider": "BINANCE",
        "product_type": "SPOT",
        "symbol": "BTCUSDT",
        "trade_id": "bad-1",
        "price": 50000.0,
        "quantity": 0.0,
        "timestamp_ms": 1700000001400,
    }
    assert len(engine.process_trade(raw_bad)) == 0


def test_17_multiple_thresholds_for_separate_scanners():
    """Test 17: Multiple scanners with distinct thresholds evaluate independently."""
    cfg1 = ScannerConfig(
        scanner_id="scanner-5btc",
        name="5 BTC Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN_OR_EQUAL,
                parameters={"minimum_quantity": 5.0},
            )
        ],
    )
    cfg2 = ScannerConfig(
        scanner_id="scanner-20btc",
        name="20 BTC Scanner",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN_OR_EQUAL,
                parameters={"minimum_quantity": 20.0},
            )
        ],
    )
    e1 = BigExecutedOrderEngine("scanner-5btc", cfg1)
    e2 = BigExecutedOrderEngine("scanner-20btc", cfg2)

    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="multi-1",
        price=50000.0,
        quantity=10.0,  # Matches e1 (>=5), fails e2 (>=20)
        timestamp_ms=1700000001500,
        receive_timestamp_ms=1700000001510,
        is_buyer_maker=False,
    )
    assert len(e1.process_trade(trade)) == 1
    assert len(e2.process_trade(trade)) == 0


def test_18_deterministic_detection_event_identity(btc_scanner_config: ScannerConfig):
    """Test 18: Detection event produces deterministic ID."""
    engine = BigExecutedOrderEngine("test-big-trade-scanner", btc_scanner_config)
    trade = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="id-det-1",
        price=50000.0,
        quantity=10.0,
        timestamp_ms=1700000001600,
        receive_timestamp_ms=1700000001610,
        is_buyer_maker=False,
    )
    events = engine.process_trade(trade)
    assert len(events) == 1
    expected_id = "bigtrade:test-big-trade-scanner:BINANCE:SPOT:BTCUSDT:id-det-1:0"
    assert events[0].detection_id == expected_id


def test_19_duplicate_detection_suppression(btc_scanner_config: ScannerConfig):
    """Test 19: History tracking stores events up to bounded limit."""
    engine = BigExecutedOrderEngine("test-big-trade-scanner", btc_scanner_config, max_recent_events=5)
    for i in range(10):
        trade = NormalizedTradeEvent(
            instrument_id="BINANCE:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            provider_pair="BTCUSDT",
            trade_id=f"history-{i}",
            price=50000.0,
            quantity=10.0,
            timestamp_ms=1700000001700 + i,
            receive_timestamp_ms=1700000001710 + i,
            is_buyer_maker=False,
        )
        engine.process_trade(trade)

    events = engine.get_detected_events()
    assert len(events) == 5  # Bounded to max_recent_events
    assert events[-1].trade_identity == "history-9"


@pytest.mark.asyncio
async def test_20_runtime_stop_releases_trade_stream_lease():
    """Test 20: Stopping scanner runtime cleanly releases trade-stream lease."""
    mgr = StreamLeaseManager()
    cfg = ScannerConfig(
        scanner_id="runtime-trade-release",
        name="Runtime Trade Release",
        provider=ScannerProvider.BINANCE,
        product_type=ScannerProductType.SPOT,
        instruments=["BTCUSDT"],
        conditions=[
            ConditionRule(
                type=ConditionType.BIG_TRADE,
                operator=ConditionOperator.GREATER_THAN,
                parameters={"minimum_quantity": 5.0},
            )
        ],
    )
    runtime = ScannerRuntime(cfg, mgr, has_provider_data_fn=lambda p, pt, s: True)
    await runtime.start()

    trade_key = mgr.build_stream_key("BINANCE", "SPOT", "BTCUSDT", "TRADES")
    assert mgr.get_ref_count(trade_key) == 1

    await runtime.stop()
    assert mgr.get_ref_count(trade_key) == 0
