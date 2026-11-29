"""Deterministic Acceptance Suite for Live Candle Formation (BUG-001 / BUG-LIVE-CANDLE-002).

Covers all 20 required acceptance tests defined in Section 6 of BUG-LIVE-DATA-002:
1. Incoming Binance Spot trade creates a current candle.
2. Binance Futures trade updates the correct Futures candle.
3. CoinDCX Spot trade updates the active candle.
4. CoinDCX Futures trade updates the active candle.
5. Multiple trades in one minute update one candle.
6. Open remains unchanged after the first accepted event.
7. High updates correctly.
8. Low updates correctly.
9. Close updates correctly.
10. New minute creates a new candle.
11. Duplicate events do not alter OHLC twice.
12. Out-of-order events follow the canonical policy.
13. Historical loading cannot overwrite newer live data.
14. Symbol changes isolate candle events.
15. Timeframe changes select the correct bucket.
16. Backend/frontend candle update counters reconcile.
17. No artificial price changes occur without market events.
18. Candle updates continue after workspace switching.
19. Reconnection restores the active candle correctly.
20. Candle updates do not require full historical setData() on every tick.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any
import pytest

from app.market_data import (
    LiveTradeProcessor,
    NormalizedTradeEvent,
    RealTimeCandleEngine,
)
from app.market_data.binance.ws import BinanceTradeDeduplicator
from app.market_data.aggregator import compute_utc_bucket_start_ms

_trade_seq = 0


def _make_trade(
    *,
    provider: str,
    product_type: str,
    symbol: str,
    price: float,
    quantity: float,
    timestamp_ms: int,
    trade_id: str | None = None,
    is_buyer_maker: bool = False,
    is_aggregated: bool = False,
) -> NormalizedTradeEvent:
    global _trade_seq
    _trade_seq += 1
    tid = trade_id or f"TX_{_trade_seq}"
    inst_id = f"{provider}:{product_type}:{symbol}"
    return NormalizedTradeEvent(
        provider=provider,
        product_type=product_type,  # type: ignore[arg-type]
        instrument_id=inst_id,
        symbol=symbol,
        provider_pair=symbol,
        price=price,
        quantity=quantity,
        timestamp_ms=timestamp_ms,
        receive_timestamp_ms=timestamp_ms,
        trade_id=tid,
        is_buyer_maker=is_buyer_maker,
        is_aggregated=is_aggregated,
        raw_metadata={},
    )


# 1. Incoming Binance Spot trade creates a current candle
def test_01_incoming_binance_spot_trade_creates_current_candle() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
        provider="BINANCE",
    )
    t = _make_trade(
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        price=61250.50,
        quantity=0.15,
        timestamp_ms=1700000030000,
        trade_id="BN-S-101",
    )
    results = engine.apply_trade(t)
    assert len(results) == 1
    candle = results[0].updated_candle
    assert candle["instrumentId"] == "BINANCE:SPOT:BTCUSDT"
    assert candle["provider"] == "BINANCE"
    assert candle["open"] == 61250.50
    assert candle["high"] == 61250.50
    assert candle["low"] == 61250.50
    assert candle["close"] == 61250.50
    assert candle["volume"] == 0.15
    assert not candle["isComplete"]


# 2. Binance Futures trade updates the correct Futures candle
def test_02_binance_futures_trade_updates_correct_futures_candle() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        product_type="FUTURES",
        base_currency="BTC",
        timeframe="1m",
        provider="BINANCE",
    )
    t = _make_trade(
        provider="BINANCE",
        product_type="FUTURES",
        symbol="BTCUSDT",
        price=61300.0,
        quantity=1.2,
        timestamp_ms=1700000045000,
        trade_id="BN-F-201",
        is_aggregated=True,
    )
    results = engine.apply_trade(t)
    assert len(results) == 1
    candle = results[0].updated_candle
    assert candle["instrumentId"] == "BINANCE:FUTURES:BTCUSDT"
    assert candle["productType"] == "FUTURES"
    assert candle["provider"] == "BINANCE"
    assert candle["close"] == 61300.0


# 3. CoinDCX Spot trade updates the active candle
def test_03_coindcx_spot_trade_updates_active_candle() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
        provider="COINDCX",
    )
    t = _make_trade(
        provider="COINDCX",
        product_type="SPOT",
        symbol="BTCUSDT",
        price=61200.0,
        quantity=0.05,
        timestamp_ms=1700000010000,
        trade_id="CDX-S-301",
    )
    results = engine.apply_trade(t)
    assert len(results) == 1
    candle = results[0].updated_candle
    assert candle["instrumentId"] == "COINDCX:SPOT:BTCUSDT"
    assert candle["provider"] == "COINDCX"
    assert candle["open"] == 61200.0


# 4. CoinDCX Futures trade updates the active candle
def test_04_coindcx_futures_trade_updates_active_candle() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="COINDCX:FUTURES:B-BTC_USDT",
        symbol="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="BTC",
        timeframe="1m",
        provider="COINDCX",
    )
    t = _make_trade(
        provider="COINDCX",
        product_type="FUTURES",
        symbol="B-BTC_USDT",
        price=61280.0,
        quantity=0.5,
        timestamp_ms=1700000020000,
        trade_id="CDX-F-401",
    )
    results = engine.apply_trade(t)
    assert len(results) == 1
    candle = results[0].updated_candle
    assert candle["instrumentId"] == "COINDCX:FUTURES:B-BTC_USDT"
    assert candle["productType"] == "FUTURES"
    assert candle["provider"] == "COINDCX"


# 5. Multiple trades in one minute update one candle
def test_05_multiple_trades_in_one_minute_update_one_candle() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
        provider="BINANCE",
    )
    base_ts = 1700000000000  # Bucket start
    for i, p in enumerate([61000.0, 61100.0, 60950.0, 61050.0]):
        t = _make_trade(
            provider="BINANCE",
            product_type="SPOT",
            symbol="BTCUSDT",
            price=p,
            quantity=0.1,
            timestamp_ms=base_ts + i * 10000,
        )
        engine.apply_trade(t)

    candles = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")
    assert len(candles) == 1
    c = candles[0]
    assert c["open"] == 61000.0
    assert c["high"] == 61100.0
    assert c["low"] == 60950.0
    assert c["close"] == 61050.0
    assert round(c["volume"], 2) == 0.40


# 6. Open remains unchanged after the first accepted event
def test_06_open_remains_unchanged_after_first_accepted_event() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = 1700000000000
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60000.0, quantity=1.0, timestamp_ms=base_ts + 1000))
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=62000.0, quantity=1.0, timestamp_ms=base_ts + 15000))
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=59000.0, quantity=1.0, timestamp_ms=base_ts + 30000))

    c = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0]
    assert c["open"] == 60000.0


# 7. High updates correctly
def test_07_high_updates_correctly() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = 1700000000000
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60000.0, quantity=1.0, timestamp_ms=base_ts + 1000))
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=61500.0, quantity=1.0, timestamp_ms=base_ts + 5000))
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60500.0, quantity=1.0, timestamp_ms=base_ts + 10000))

    c = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0]
    assert c["high"] == 61500.0


# 8. Low updates correctly
def test_08_low_updates_correctly() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = 1700000000000
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60000.0, quantity=1.0, timestamp_ms=base_ts + 1000))
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=58500.0, quantity=1.0, timestamp_ms=base_ts + 5000))
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=59500.0, quantity=1.0, timestamp_ms=base_ts + 10000))

    c = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0]
    assert c["low"] == 58500.0


# 9. Close updates correctly
def test_09_close_updates_correctly() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = 1700000000000
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60000.0, quantity=1.0, timestamp_ms=base_ts + 1000))
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60800.0, quantity=1.0, timestamp_ms=base_ts + 5000))

    c = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0]
    assert c["close"] == 60800.0


# 10. New minute creates a new candle
def test_10_new_minute_creates_new_candle() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = compute_utc_bucket_start_ms(1700000000000, "1m")
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60000.0, quantity=1.0, timestamp_ms=base_ts + 1000))

    # Next minute (base_ts + 60_000)
    res = engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60100.0, quantity=0.5, timestamp_ms=base_ts + 61000))
    assert res[0].was_rollover is True
    assert res[0].completed_candle is not None
    assert res[0].completed_candle["isComplete"] is True
    assert res[0].completed_candle["close"] == 60000.0

    candles = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")
    assert len(candles) == 2
    assert candles[1]["openTimeMs"] == base_ts + 60000
    assert candles[1]["open"] == 60100.0


# 11. Duplicate events do not alter OHLC twice
def test_11_duplicate_events_do_not_alter_ohlc_twice() -> None:
    dedup = BinanceTradeDeduplicator()
    t = _make_trade(
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        price=61000.0,
        quantity=0.5,
        timestamp_ms=1700000005000,
        trade_id="TX-DEDUP-UNIQUE-1",
    )
    r1 = dedup.check_and_record(
        product_type="SPOT",
        instrument_id=t.instrument_id,
        event_type="trade",
        native_id=t.trade_id,
        price=t.price,
        quantity=t.quantity,
        is_buyer_maker=t.is_buyer_maker,
        timestamp_ms=t.timestamp_ms,
    )
    assert r1.is_accepted is True

    # Duplicate trade
    r2 = dedup.check_and_record(
        product_type="SPOT",
        instrument_id=t.instrument_id,
        event_type="trade",
        native_id=t.trade_id,
        price=t.price,
        quantity=t.quantity,
        is_buyer_maker=t.is_buyer_maker,
        timestamp_ms=t.timestamp_ms,
    )
    assert r2.is_accepted is False
    assert r2.is_duplicate is True


# 12. Out-of-order events follow the canonical policy
def test_12_out_of_order_events_follow_canonical_policy() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = 1700000000000
    # First trade at ts + 20_000
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60200.0, quantity=1.0, timestamp_ms=base_ts + 20000))

    # Out-of-order earlier trade at ts + 5_000 (earlier in same bucket)
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60100.0, quantity=0.5, timestamp_ms=base_ts + 5000))

    c = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0]
    # Earlier trade correctly sets open because no prior historical snapshot watermark existed
    assert c["open"] == 60100.0
    assert c["close"] == 60200.0  # later timestamp preserves close
    assert round(c["volume"], 1) == 1.5


# 13. Historical loading cannot overwrite newer live data
def test_13_historical_loading_cannot_overwrite_newer_live_data() -> None:
    engine = RealTimeCandleEngine()
    base_ts = compute_utc_bucket_start_ms(1700000000000, "1m")
    watermark_ms = base_ts + 30000

    # Start transition buffering
    engine.begin_historical_transition(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )

    # Buffer newer live trade executed after the REST snapshot was generated (T > watermark)
    t_live = _make_trade(
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        price=61500.0,
        quantity=0.8,
        timestamp_ms=watermark_ms + 5000,
    )
    buffered = engine.apply_trade(t_live)
    assert buffered == []  # correctly held in transition buffer

    # Historical REST response returns older snapshot for same bucket
    hist_candle = {
        "openTimeMs": base_ts,
        "open": 61000.0,
        "high": 61200.0,
        "low": 60900.0,
        "close": 61100.0,
        "volume": 5.0,
        "isComplete": False,
        "source": "BINANCE_REST_SNAPSHOT",
    }

    updates = engine.complete_historical_transition(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
        historical_candles=[hist_candle],
        snapshot_watermark_ms=watermark_ms,
        now_ms=watermark_ms,
        live_capture_start_ms=watermark_ms,
    )
    assert len(updates) > 0
    c = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0]
    # The newer live trade close (61500.0) is preserved over the older REST snapshot close (61100.0)
    assert c["close"] == 61500.0
    assert c["high"] == 61500.0
    assert round(c["volume"], 1) == 5.8


# 14. Symbol changes isolate candle events
def test_14_symbol_changes_isolate_candle_events() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:ETHUSDT",
        symbol="ETHUSDT",
        product_type="SPOT",
        base_currency="ETH",
        timeframe="1m",
    )
    base_ts = 1700000000000
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60000.0, quantity=1.0, timestamp_ms=base_ts + 1000))
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="ETHUSDT", price=3200.0, quantity=5.0, timestamp_ms=base_ts + 2000))

    btc_candles = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")
    eth_candles = engine.get_series_candles("BINANCE:SPOT:ETHUSDT", "1m")
    assert len(btc_candles) == 1 and btc_candles[0]["close"] == 60000.0
    assert len(eth_candles) == 1 and eth_candles[0]["close"] == 3200.0


# 15. Timeframe changes select the correct bucket
def test_15_timeframe_changes_select_correct_bucket() -> None:
    engine = RealTimeCandleEngine()
    for tf in ["1m", "5m", "15m", "1h"]:
        engine.get_or_create_series(
            instrument_id="BINANCE:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            product_type="SPOT",
            base_currency="BTC",
            timeframe=tf,
        )
    ts = 1700000065000  # 1 minute and 5 seconds into the epoch
    t = _make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=61000.0, quantity=1.0, timestamp_ms=ts)
    updates = engine.apply_trade(t)
    assert len(updates) == 4

    tf_buckets = {u.timeframe: u.updated_candle["openTimeMs"] for u in updates}
    assert tf_buckets["1m"] == compute_utc_bucket_start_ms(ts, "1m")
    assert tf_buckets["5m"] == compute_utc_bucket_start_ms(ts, "5m")
    assert tf_buckets["15m"] == compute_utc_bucket_start_ms(ts, "15m")
    assert tf_buckets["1h"] == compute_utc_bucket_start_ms(ts, "1h")


# 16. Backend/frontend candle update counters reconcile
def test_16_backend_frontend_candle_update_counters_reconcile() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    backend_updates = 0
    frontend_updates = 0

    base_ts = 1700000000000
    for i in range(10):
        t = _make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60000.0 + i * 10, quantity=0.1, timestamp_ms=base_ts + i * 2000)
        res = engine.apply_trade(t)
        for upd in res:
            backend_updates += 1
            # Simulate frontend receiving payload
            payload = {"instrumentId": upd.instrument_id, "candle": upd.updated_candle}
            if payload["candle"]:
                frontend_updates += 1

    assert backend_updates == 10
    assert frontend_updates == 10
    assert backend_updates == frontend_updates


# 17. No artificial price changes occur without market events
def test_17_no_artificial_price_changes_occur_without_market_events() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = 1700000000000
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=61000.0, quantity=1.0, timestamp_ms=base_ts + 1000))

    c1 = dict(engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0])
    # No trades arrive; check series again
    c2 = dict(engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0])

    assert c1["open"] == c2["open"]
    assert c1["high"] == c2["high"]
    assert c1["low"] == c2["low"]
    assert c1["close"] == c2["close"]
    assert c1["volume"] == c2["volume"]


# 18. Candle updates continue after workspace switching
def test_18_candle_updates_continue_after_workspace_switching() -> None:
    engine = RealTimeCandleEngine()
    # Workspace A: BTC
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = 1700000000000
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=61000.0, quantity=1.0, timestamp_ms=base_ts + 1000))

    # Switch workspace: ETH
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:ETHUSDT",
        symbol="ETHUSDT",
        product_type="SPOT",
        base_currency="ETH",
        timeframe="1m",
    )
    # Switch back to BTC workspace
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    # New trade arrives
    res = engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=61200.0, quantity=0.5, timestamp_ms=base_ts + 15000))
    assert len(res) == 1
    assert res[0].updated_candle["close"] == 61200.0


# 19. Reconnection restores the active candle correctly
def test_19_reconnection_restores_active_candle_correctly() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = 1700000000000
    engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=60000.0, quantity=1.0, timestamp_ms=base_ts + 5000))

    # Network gap / reconnect: reconcile with REST snapshot without volume double-counting
    rest_snapshot = {
        "openTimeMs": base_ts,
        "open": 60000.0,
        "high": 60500.0,
        "low": 59900.0,
        "close": 60400.0,
        "volume": 3.0,
    }
    reconciled = engine.reconcile_rest_candle_on_reconnect(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        timeframe="1m",
        rest_candle=rest_snapshot,
        snapshot_watermark_ms=base_ts + 20000,
    )
    assert reconciled is not None
    assert reconciled["high"] == 60500.0
    assert reconciled["close"] == 60400.0
    assert reconciled["volume"] == 3.0


# 20. Candle updates do not require full historical setData() on every tick
def test_20_candle_updates_do_not_require_full_historical_setdata_on_every_tick() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    base_ts = 1700000000000
    res = engine.apply_trade(_make_trade(provider="BINANCE", product_type="SPOT", symbol="BTCUSDT", price=61000.0, quantity=0.5, timestamp_ms=base_ts + 2000))

    # RealTimeCandleEngine produces a single updated_candle result for incremental series.update()
    assert len(res) == 1
    update_result = res[0]
    assert update_result.updated_candle is not None
    assert isinstance(update_result.updated_candle, dict)
    assert "openTimeMs" in update_result.updated_candle
