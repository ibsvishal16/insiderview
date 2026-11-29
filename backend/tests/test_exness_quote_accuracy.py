"""Targeted Unit Tests for Exness Quote Ordering, Deduplication, and Candle Integrity (ISTS-2.4.3).

Verifies the 17 required scenarios:
1. Normal chronological quotes preserve candle OHLC.
2. Older quote cannot corrupt the current active forming candle.
3. Late quote updates the correct retained historical bucket.
4. Out-of-retention quote does not modify unrelated candles.
5. Missing timestamp handled safely.
6. Invalid or future timestamp handled safely.
7. Equal timestamps with different values handled deterministically.
8. Exact duplicate event is processed once (retransmission dropped).
9. Same Bid/Ask with different timestamp remains a valid quote update.
10. Different price quote is never incorrectly deduplicated.
11. Dedup cache remains bounded.
12. Dedup cache eviction remains observable.
13. Bid/Ask validation remains correct (crossed quotes rejected).
14. Spread calculation remains correct (spread = ask - bid).
15. Forex volume remains unavailable (volumeAvailable=False, volume=None).
16. Existing Exness quote queue fairness remains intact.
17. Existing byte reservations are released correctly.
"""

from __future__ import annotations

import asyncio
import math
from typing import Any
import pytest

from app.market_data.byte_budget import AggregateByteBudgetManager
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.live import ExnessLiveMarketData, ExnessQuoteDeduplicator
from app.market_data.exness.normalizer import (
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessQuoteTick,
)


def _make_live(
    byte_budget: AggregateByteBudgetManager | None = None,
    max_queue_size: int = 500,
    on_quote_callback: Any = None,
    on_candle_callback: Any = None,
) -> ExnessLiveMarketData:
    cfg = ExnessConfig(
        account_id="12345678",
        api_key="mock-key",
        api_secret="mock-secret",
        ws_url="wss://mock.exness.com/ws",
        rest_base_url="https://mock.exness.com",
    )
    auth = ExnessAuthenticationService(cfg)
    return ExnessLiveMarketData(
        config=cfg,
        auth_service=auth,
        byte_budget=byte_budget,
        max_queue_size=max_queue_size,
        on_quote_callback=on_quote_callback,
        on_candle_callback=on_candle_callback,
    )


# ============================================================================
# Scenario 1: Normal chronological quotes preserve candle OHLC
# ============================================================================
@pytest.mark.asyncio
async def test_normal_chronological_quotes_preserve_candle_ohlc() -> None:
    emitted_candles: list[dict[str, Any]] = []

    async def _on_candle(c: dict[str, Any]) -> None:
        emitted_candles.append(c)

    live = _make_live(on_candle_callback=_on_candle)
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    # Base minute: 1704067200000 (00:00:00 UTC)
    # Quote 1 at :05 -> mid = 1.0800 (Open, High, Low, Close = 1.0800)
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0799, "ask": 1.0801, "timestamp_ms": 1704067205000}
    )
    # Quote 2 at :15 -> mid = 1.0820 (High = 1.0820, Close = 1.0820)
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0819, "ask": 1.0821, "timestamp_ms": 1704067215000}
    )
    # Quote 3 at :30 -> mid = 1.0790 (Low = 1.0790, Close = 1.0790)
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0789, "ask": 1.0791, "timestamp_ms": 1704067230000}
    )
    # Quote 4 at :45 -> mid = 1.0810 (Close = 1.0810)
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0809, "ask": 1.0811, "timestamp_ms": 1704067245000}
    )

    forming = live._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]
    assert forming["open"] == pytest.approx(1.0800)
    assert forming["high"] == pytest.approx(1.0820)
    assert forming["low"] == pytest.approx(1.0790)
    assert forming["close"] == pytest.approx(1.0810)
    assert forming["tickCount"] == 4
    assert forming["openTimeMs"] == 1704067200000
    assert forming["isComplete"] is False

    await live.stop()


# ============================================================================
# Scenario 2: Older quote cannot corrupt current forming candle
# ============================================================================
@pytest.mark.asyncio
async def test_older_quote_cannot_corrupt_current_forming_candle() -> None:
    live = _make_live()
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    # Minute 1: 1704067200000
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": 1704067205000}
    )
    # Minute 2: 1704067260000 (Rollover)
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0850, "ask": 1.0852, "timestamp_ms": 1704067265000}
    )

    forming_before = dict(live._forming_bars[("EXNESS:FOREX:EURUSD", "1m")])
    assert forming_before["openTimeMs"] == 1704067260000
    assert forming_before["open"] == pytest.approx(1.0851)
    assert forming_before["close"] == pytest.approx(1.0851)

    # Out-of-order quote arrives belonging to Minute 1 (1704067200000) with a drastic price
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0100, "ask": 1.0102, "timestamp_ms": 1704067235000}
    )

    # Current forming candle for Minute 2 MUST REMAIN COMPLETELY UNTOUCHED
    forming_after = live._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]
    assert forming_after["openTimeMs"] == 1704067260000
    assert forming_after["open"] == pytest.approx(1.0851)
    assert forming_after["high"] == pytest.approx(1.0851)
    assert forming_after["low"] == pytest.approx(1.0851)
    assert forming_after["close"] == pytest.approx(1.0851)
    assert forming_after["tickCount"] == 1  # Not incremented by Minute 1 quote

    # Status reflects late quote was detected
    assert live.get_status().lateQuoteCount >= 1

    await live.stop()


# ============================================================================
# Scenario 3: Late quote updates correct retained historical bucket
# ============================================================================
@pytest.mark.asyncio
async def test_late_quote_updates_correct_retained_historical_bucket() -> None:
    emitted: list[dict[str, Any]] = []

    async def _on_candle(c: dict[str, Any]) -> None:
        emitted.append(c)

    live = _make_live(on_candle_callback=_on_candle)
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    # Minute 1: 1704067200000
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": 1704067205000}
    )
    # Minute 2: 1704067260000 (Finalizes Minute 1 into retained bars)
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0850, "ask": 1.0852, "timestamp_ms": 1704067265000}
    )

    # Late quote for Minute 1 arrives at :40 with high 1.0890
    emitted.clear()
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0889, "ask": 1.0891, "timestamp_ms": 1704067240000}
    )

    # Check retained historical bar for Minute 1 was safely updated
    retained_m1 = live._retained_bars[("EXNESS:FOREX:EURUSD", "1m")][1704067200000]
    assert retained_m1["high"] == pytest.approx(1.0890)
    assert retained_m1["close"] == pytest.approx(1.0890)  # Later event time (:40 > :05)
    assert retained_m1["dataQuality"] == "RECONCILED_OHLCV_CONDITIONAL"
    assert retained_m1["isComplete"] is True

    # Updated historical candle was emitted
    assert len(emitted) == 1
    assert emitted[0]["openTimeMs"] == 1704067200000
    assert emitted[0]["high"] == pytest.approx(1.0890)

    await live.stop()


# ============================================================================
# Scenario 4: Out-of-retention quote does not modify unrelated candles
# ============================================================================
@pytest.mark.asyncio
async def test_out_of_retention_quote_does_not_modify_unrelated_candles() -> None:
    live = _make_live()
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    # Current candle at 1704067200000
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": 1704067205000}
    )
    forming_before = dict(live._forming_bars[("EXNESS:FOREX:EURUSD", "1m")])

    # Quote from 10 days ago (outside any retention buffer)
    old_ts = 1704067200000 - (10 * 86400 * 1000)
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0500, "ask": 1.0502, "timestamp_ms": old_ts}
    )

    # Current forming candle is completely unmodified
    assert live._forming_bars[("EXNESS:FOREX:EURUSD", "1m")] == forming_before
    # Diagnostic counter reflects unattributable quote
    assert live.get_status().unattributableQuoteCount == 1

    await live.stop()


# ============================================================================
# Scenario 5: Missing timestamp handled safely
# ============================================================================
@pytest.mark.asyncio
async def test_missing_timestamp_handled_safely() -> None:
    live = _make_live()
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    # Quote with missing timestamp
    ok = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802}
    )
    assert ok is False
    assert live.get_status().invalidQuoteCount == 1
    assert len(live._forming_bars) == 0

    await live.stop()


# ============================================================================
# Scenario 6: Invalid timestamp handled safely
# ============================================================================
@pytest.mark.asyncio
async def test_invalid_timestamp_handled_safely() -> None:
    live = _make_live()
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    # 1. Non-positive timestamp
    ok1 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": -500}
    )
    assert ok1 is False

    # 2. Distant future timestamp (e.g. year 2099)
    future_ts = 4102444800000
    ok2 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": future_ts}
    )
    assert ok2 is False
    assert live.get_status().invalidQuoteCount == 2

    await live.stop()


# ============================================================================
# Scenario 7: Equal timestamp with different values handled deterministically
# ============================================================================
@pytest.mark.asyncio
async def test_equal_timestamp_with_different_values_handled_deterministically() -> None:
    live = _make_live()
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    ts = 1704067205000
    # First quote at ts: mid = 1.0801
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": ts}
    )
    # Second quote at same ts with different price: mid = 1.0806
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0805, "ask": 1.0807, "timestamp_ms": ts}
    )

    forming = live._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]
    assert forming["high"] == pytest.approx(1.0806)
    assert forming["close"] == pytest.approx(1.0806)
    assert forming["tickCount"] == 2

    await live.stop()


# ============================================================================
# Scenario 8: Exact duplicate event is processed once
# ============================================================================
@pytest.mark.asyncio
async def test_exact_duplicate_event_is_processed_once() -> None:
    live = _make_live()
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    quote_payload = {
        "symbol": "EURUSD",
        "bid": 1.0800,
        "ask": 1.0802,
        "timestamp_ms": 1704067205000,
    }

    # First send: processed
    q1 = await live.process_raw_quote(quote_payload)
    assert q1 is not None
    assert live.get_status().quoteCount == 1
    assert live.get_status().duplicateQuoteCount == 0

    # Second send (retransmission of exact same payload): dropped by deduplicator
    q2 = await live.process_raw_quote(quote_payload)
    assert q2 is not None
    assert live.get_status().quoteCount == 1  # Unchanged
    assert live.get_status().duplicateQuoteCount == 1  # Exactly 1 duplicate recorded
    assert live._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]["tickCount"] == 1

    await live.stop()


# ============================================================================
# Scenario 9: Same Bid/Ask with different timestamp is valid update
# ============================================================================
@pytest.mark.asyncio
async def test_same_bid_ask_with_different_timestamp_is_valid_update() -> None:
    live = _make_live()
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    # Quote 1 at :05
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": 1704067205000}
    )
    # Quote 2 at :10 (same bid/ask, but valid new tick timestamp)
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": 1704067210000}
    )

    assert live.get_status().quoteCount == 2
    assert live.get_status().duplicateQuoteCount == 0
    assert live._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]["tickCount"] == 2

    await live.stop()


# ============================================================================
# Scenario 10: Different price quote is never incorrectly deduplicated
# ============================================================================
@pytest.mark.asyncio
async def test_different_price_quote_never_incorrectly_deduplicated() -> None:
    dedup = ExnessQuoteDeduplicator(max_capacity=100)

    # Same timestamp, different prices
    is_dup1 = dedup.check_and_record(
        provider="EXNESS", instrument_id="EXNESS:FOREX:EURUSD", bid=1.0800, ask=1.0802, timestamp_ms=1700000000000
    )
    is_dup2 = dedup.check_and_record(
        provider="EXNESS", instrument_id="EXNESS:FOREX:EURUSD", bid=1.0805, ask=1.0807, timestamp_ms=1700000000000
    )

    assert is_dup1 is False
    assert is_dup2 is False
    assert dedup.size == 2
    assert dedup.duplicate_count == 0


# ============================================================================
# Scenario 11: Dedup cache remains bounded
# ============================================================================
def test_dedup_cache_remains_bounded() -> None:
    dedup = ExnessQuoteDeduplicator(max_capacity=50)

    # Insert 60 unique quotes
    for i in range(60):
        is_dup = dedup.check_and_record(
            provider="EXNESS",
            instrument_id="EXNESS:FOREX:EURUSD",
            bid=1.0800 + i * 0.0001,
            ask=1.0802 + i * 0.0001,
            timestamp_ms=1700000000000 + i * 1000,
        )
        assert is_dup is False

    # Cache is strictly bounded at max_capacity (50)
    assert dedup.size == 50


# ============================================================================
# Scenario 12: Dedup cache eviction remains observable
# ============================================================================
def test_dedup_cache_eviction_remains_observable() -> None:
    dedup = ExnessQuoteDeduplicator(max_capacity=50)

    for i in range(60):
        dedup.check_and_record(
            provider="EXNESS",
            instrument_id="EXNESS:FOREX:EURUSD",
            bid=1.0800 + i * 0.0001,
            ask=1.0802 + i * 0.0001,
            timestamp_ms=1700000000000 + i * 1000,
        )

    # Exactly 10 items evicted (60 - 50 = 10)
    assert dedup.evictions_count == 10


# ============================================================================
# Scenario 13: Bid/Ask validation remains correct
# ============================================================================
@pytest.mark.asyncio
async def test_bid_ask_validation_remains_correct() -> None:
    live = _make_live()

    # 1. Crossed quote (ask < bid) -> rejected
    ok1 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0810, "ask": 1.0800, "timestamp_ms": 1700000000000}
    )
    assert ok1 is False
    assert live.get_status().invalidQuoteCount == 1

    # 2. Non-positive price -> rejected
    ok2 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 0.0, "ask": 1.0800, "timestamp_ms": 1700000000000}
    )
    assert ok2 is False
    assert live.get_status().invalidQuoteCount == 2

    await live.stop()


# ============================================================================
# Scenario 14: Spread calculation remains correct
# ============================================================================
@pytest.mark.asyncio
async def test_spread_calculation_remains_correct() -> None:
    live = _make_live()

    # Valid quote: spread derived accurately
    q = await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0803, "timestamp_ms": 1700000000000}
    )
    assert q is not None
    assert q.spread == pytest.approx(0.0003)
    assert q.mid == pytest.approx(1.08015)

    await live.stop()


# ============================================================================
# Scenario 15: Forex volume remains unavailable
# ============================================================================
@pytest.mark.asyncio
async def test_forex_volume_remains_unavailable() -> None:
    live = _make_live()
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    q = await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": 1704067205000}
    )
    assert q is not None
    assert q.volume is None

    bar = live._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]
    assert bar["volumeAvailable"] is False
    assert bar["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT
    assert bar["volume"] is None

    await live.stop()


# ============================================================================
# Scenario 16: Existing Exness quote queue fairness remains intact
# ============================================================================
@pytest.mark.asyncio
async def test_queue_fairness_remains_intact() -> None:
    processed_symbols: list[str] = []

    async def _on_quote(q: ExnessQuoteTick) -> None:
        processed_symbols.append(q.symbol)

    live = _make_live(on_quote_callback=_on_quote)

    for sym in ("EURUSD", "GBPUSD"):
        for i in range(2):
            live.enqueue_raw_quote(
                {"symbol": sym, "bid": 1.0 + i, "ask": 1.1 + i, "timestamp_ms": 1700000000000 + i * 1000},
                raw_bytes=50,
            )

    await live._drain_step(max_per_queue=1)
    # Both symbols received fair 1 quote each in first cycle
    assert len(processed_symbols) == 2
    assert set(processed_symbols) == {"EURUSD", "GBPUSD"}

    await live.drain()
    assert len(processed_symbols) == 4

    await live.stop()


# ============================================================================
# Scenario 17: Existing byte reservations are released correctly
# ============================================================================
@pytest.mark.asyncio
async def test_byte_reservations_released_correctly() -> None:
    budget = AggregateByteBudgetManager()
    live = _make_live(byte_budget=budget)

    live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0800, "ask": 1.0802, "timestamp_ms": 1700000000000},
        raw_bytes=250,
    )
    assert budget.global_reserved_bytes == 250

    await live.drain()
    # Fully released after processing
    assert budget.global_reserved_bytes == 0

    await live.stop()
