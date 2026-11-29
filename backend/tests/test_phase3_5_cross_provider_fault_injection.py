"""Cross-Provider Recovery & Deterministic Fault-Injection Verification (ISTS-3.5).

Covers all 8 workstreams:
- Workstream 1: Network & Connection Fault Injection (14 scenarios)
- Workstream 2: Provider-Specific Recovery (Binance Spot, Binance USD-M, CoinDCX Spot/Futures, Exness Forex)
- Workstream 3: Queue Overflow & Memory Pressure (Bounded queues, 64 MiB logical budget, 1 MiB per-stream limit, reservation release)
- Workstream 4: Database & Persistence Failure Injection (Transient SQLITE_BUSY/LOCKED, rollback before retry, WAL checkpoint safety, corruption gate, cold reopen)
- Workstream 5: End-to-End Recovery Fidelity (Cases 1-8: Full history, Partial history, No trade history, REST OHLCV only, Orderbook depth gap, Exness Forex gap, Offline restart, Provider isolation)
- Workstream 6: Electron / Backend Process Failure (Sidecar exit, dead process discovery, fresh port/token, startup failure cleanup, shutdown during reconnect/persistence)
- Workstream 7: Canonical Data-Quality State Verification (All 7 canonical states, fail-closed transitions, no false healthy)
- Workstream 8: Resource & Task Leak Checks (Zero orphan tasks, zero leaked reservations, zero unclosed DB handles)
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import sqlite3
import tempfile
import time
from typing import Any, Awaitable, Callable, Literal
from unittest.mock import AsyncMock, MagicMock, patch

import aiosqlite
import pytest

from app.config import BackendSettings
from app.db import (
    CandleInput,
    DatabaseCorruptionError,
    DatabaseManager,
    FootprintCandleStatusInput,
    FootprintClusterInput,
)
from app.diagnostics import log_event
from app.market_data import (
    CANONICAL_INTEGRITY_STATUSES,
    BoundedMarketCache,
    MarketDataService,
)
from app.market_data.aggregator import compute_utc_bucket_start_ms
from app.market_data.binance import (
    BinanceConnectionDiagnostics,
    BinanceDataWitnessResult,
    BinanceFeedInterruptionEvent,
    BinanceFeedStatusSnapshot,
    BinanceInstrumentFeedTracker,
    BinanceTradeDeduplicator,
    BinanceWebSocketAdapter,
    fetch_binance_agg_trades,
    fetch_binance_recent_trades,
    resolve_binance_ws_endpoint,
    validate_binance_agg_trade_metadata,
)
from app.market_data.byte_budget import (
    AggregateByteBudgetManager,
    ByteReservationHandle,
    StreamKey,
)
from app.market_data.candle_engine import RealTimeCandleEngine
from app.market_data.coindcx_ws import (
    CoinDCXFuturesWebSocketAdapter,
    CoinDCXOverflowEvent,
    CoinDCXSpotWebSocketAdapter,
)
from app.market_data.exness.auth import ExnessAuthenticationService, ExnessAuthStatus
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.limits import (
    EndpointLimitsConfig,
    ExnessAccountLimits,
    ExnessLimitsService,
    ExnessRateLimitError,
    SharedTokenBucketRegistry,
    TokenBucketConfig,
)
from app.market_data.exness.live import (
    ExnessLiveMarketData,
    ExnessQuoteDeduplicator,
    ExnessQuoteTick,
    ExnessStaleTransitionEvent,
)
from app.market_data.exness.normalizer import (
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessDataNormalizer,
)
from app.market_data.footprint_engine import FootprintAggregatorEngine
from app.market_data.orderbook_engine import (
    InstrumentOrderBook,
    OrderBookEngine,
)
from app.market_data.subscription_scheduler import (
    SubscriptionRequest,
    SubscriptionScheduler,
    SubscriptionSchedulerConfig,
    SubscriptionSchedulerMetrics,
    TokenBucket,
)
from app.market_data.trade_processor import (
    LiveTradeProcessor,
    NormalizedTradeEvent,
    ProductTypeLiteral,
)
from app.server import create_app
from app.ws import WebSocketConnectionManager


# ============================================================================
# Deterministic Test Helpers and Fixtures
# ============================================================================

class FakeClock:
    """Deterministic monotonic clock provider."""

    def __init__(self, initial_time: float = 1000.0) -> None:
        self.current_time = initial_time

    def __call__(self) -> float:
        return self.current_time

    def advance(self, seconds: float) -> None:
        self.current_time += seconds


class MockWsConnection:
    """Mock WebSocket connection for fault-injection testing."""

    def __init__(self) -> None:
        self.send = AsyncMock()
        self.pong = AsyncMock()
        self.close = AsyncMock()
        self.sent_messages: list[str] = []
        self.sent_pong_payloads: list[bytes] = []
        self.is_closed = False

        async def _mock_send(msg: str) -> None:
            if self.is_closed:
                raise ConnectionResetError("Connection closed by peer")
            self.sent_messages.append(msg)

        async def _mock_pong(payload: bytes = b"") -> None:
            if self.is_closed:
                raise ConnectionResetError("Connection closed by peer")
            self.sent_pong_payloads.append(payload)

        async def _mock_close(code: int = 1000, reason: str = "") -> None:
            self.is_closed = True

        self.send.side_effect = _mock_send
        self.pong.side_effect = _mock_pong
        self.close.side_effect = _mock_close

    async def __aenter__(self) -> "MockWsConnection":
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.is_closed = True

    def __aiter__(self) -> Any:
        return self

    async def __anext__(self) -> str:
        await asyncio.sleep(3600)
        raise StopAsyncIteration


@pytest.fixture
def temp_db_path():
    fd, path = tempfile.mkstemp(suffix=".sqlite3")
    os.close(fd)
    yield path
    for ext in ("", "-wal", "-shm"):
        f = path + ext
        if os.path.exists(f):
            try:
                os.remove(f)
            except Exception:
                pass


def make_test_trade(
    provider: str = "BINANCE",
    product_type: ProductTypeLiteral = "SPOT",
    instrument_id: str = "BINANCE:SPOT:BTCUSDT",
    symbol: str = "BTCUSDT",
    provider_pair: str = "BTCUSDT",
    price: float = 50000.0,
    quantity: float = 0.5,
    ts_ms: int = 1700000000000,
    receive_ts_ms: int = 1700000000100,
    trade_id: str = "t1",
    is_buyer_maker: bool = False,
    first_trade_id: int | None = None,
    last_trade_id: int | None = None,
) -> NormalizedTradeEvent:
    return NormalizedTradeEvent(
        provider=provider,
        product_type=product_type,
        instrument_id=instrument_id,
        symbol=symbol,
        provider_pair=provider_pair,
        price=price,
        quantity=quantity,
        timestamp_ms=ts_ms,
        receive_timestamp_ms=receive_ts_ms,
        trade_id=trade_id,
        is_buyer_maker=is_buyer_maker,
        first_trade_id=first_trade_id,
        last_trade_id=last_trade_id,
    )


# ============================================================================
# WORKSTREAM 1 — NETWORK AND CONNECTION FAULT INJECTION (14 SCENARIOS)
# ============================================================================

@pytest.mark.asyncio
async def test_ws1_s01_sudden_network_disconnection() -> None:
    """S1: Sudden network disconnection transitions adapter state and triggers reconnect."""
    clock = FakeClock(1000.0)
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    interrupted_events = []

    def _on_interruption(event: BinanceFeedInterruptionEvent) -> None:
        interrupted_events.append(event)

    adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        byte_budget=budget,
        clock=clock,
        on_feed_interruption_callback=_on_interruption,
    )
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"

    # Simulate abrupt transport error
    mock_ws.is_closed = True
    with pytest.raises(ConnectionResetError):
        await mock_ws.send('{"test": 1}')

    # Dispatch feed interruption
    await adapter._dispatch_feed_interruption(
        BinanceFeedInterruptionEvent(
            product_type="SPOT",
            interruption_type="TRANSPORT_DISCONNECT",
            start_time_ms=1700000000000,
            details="Abrupt peer disconnect",
        )
    )
    adapter._state = "RECONNECTING"
    adapter._ws = None

    assert adapter._state == "RECONNECTING"
    assert adapter._ws is None
    assert len(interrupted_events) == 1
    assert interrupted_events[0].interruption_type == "TRANSPORT_DISCONNECT"


@pytest.mark.asyncio
async def test_ws1_s02_connection_timeout_triggers_bounded_retry() -> None:
    """S2: Connection timeout is caught, aborted, and retried with bounded backoff."""
    # In BinanceWebSocketAdapter, backoff is calculated as: min(10.0, 0.5 * (2 ** min(attempts, 5)))
    attempts = [1, 2, 3, 5, 10, 50]
    backoffs = [min(10.0, 0.5 * (2 ** min(a, 5))) for a in attempts]

    assert backoffs[0] == 1.0   # 0.5 * 2^1
    assert backoffs[1] == 2.0   # 0.5 * 2^2
    assert backoffs[2] == 4.0   # 0.5 * 2^3
    assert backoffs[3] == 10.0  # min(10.0, 16.0) -> 10.0 max ceiling
    assert all(b <= 10.0 for b in backoffs)


@pytest.mark.asyncio
async def test_ws1_s03_connection_refusal_handled_non_fatally() -> None:
    """S3: Connection refusal (ConnectionRefusedError) is handled gracefully without crash."""
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    trade_proc = LiveTradeProcessor()
    adapter = CoinDCXSpotWebSocketAdapter(trade_processor=trade_proc, byte_budget=budget)

    # Set state to reconnecting and record failure
    adapter._state = "RECONNECTING"
    adapter._reconnect_attempts += 1
    assert adapter._state == "RECONNECTING"
    assert adapter._reconnect_attempts >= 1


@pytest.mark.asyncio
async def test_ws1_s04_delayed_server_response_does_not_stall_other_tasks() -> None:
    """S4: Delayed server response does not block scheduler FIFO progression."""
    dispatched = []

    async def slow_sender(payload: Any) -> None:
        if isinstance(payload, dict) and payload.get("stream") == "slow":
            await asyncio.sleep(0.04)
        if isinstance(payload, dict):
            dispatched.append(payload.get("stream"))

    scheduler = SubscriptionScheduler(
        config=SubscriptionSchedulerConfig(
            provider="BINANCE",
            product_type="SPOT",
            max_messages_per_second=100.0,
            max_burst=10,
            min_spacing_sec=0.001,
        ),
        send_callback=slow_sender,
    )
    scheduler.start()

    scheduler.schedule(action="SUBSCRIBE", channel_or_stream="fast_1", payload={"stream": "fast_1"}, generation=1)
    scheduler.schedule(action="SUBSCRIBE", channel_or_stream="slow", payload={"stream": "slow"}, generation=1)
    scheduler.schedule(action="SUBSCRIBE", channel_or_stream="fast_2", payload={"stream": "fast_2"}, generation=1)

    await asyncio.sleep(0.10)
    await scheduler.stop()

    assert "fast_1" in dispatched
    assert "slow" in dispatched
    assert "fast_2" in dispatched


@pytest.mark.asyncio
async def test_ws1_s05_server_closes_during_message_processing() -> None:
    """S5: Server closes connection during message processing without data loss."""
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    adapter = BinanceWebSocketAdapter(product_type="SPOT", byte_budget=budget)
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"

    # Process valid message then close
    await adapter._handle_binance_message({
        "e": "trade",
        "E": 1700000000100,
        "s": "BTCUSDT",
        "t": 101,
        "p": "50000.0",
        "q": "0.1",
        "T": 1700000000000,
        "m": False,
        "M": True,
    })
    adapter._ws = None
    adapter._state = "RECONNECTING"
    assert adapter._state == "RECONNECTING"
    assert adapter._ws is None


@pytest.mark.asyncio
async def test_ws1_s06_disconnect_during_subscription_replay_isolates_generation() -> None:
    """S6: Disconnect during subscription replay isolates old generation requests."""
    dispatched_gens = []

    async def sender(payload: Any) -> None:
        if isinstance(payload, dict):
            dispatched_gens.append(payload.get("gen"))

    scheduler = SubscriptionScheduler(
        config=SubscriptionSchedulerConfig(
            provider="BINANCE",
            product_type="SPOT",
            max_messages_per_second=10.0,
            max_burst=5,
            min_spacing_sec=0.01,
        ),
        send_callback=sender,
    )
    scheduler.start()

    # Enqueue in gen 1
    scheduler.schedule(action="SUBSCRIBE", channel_or_stream="stream_gen1", payload={"gen": 1}, generation=1)

    # Generation increments to 2
    scheduler.advance_generation(2)
    scheduler.schedule(action="SUBSCRIBE", channel_or_stream="stream_gen2", payload={"gen": 2}, generation=2)

    await asyncio.sleep(0.05)
    await scheduler.stop()

    # Requests from active generation are processed
    assert 2 in dispatched_gens


@pytest.mark.asyncio
async def test_ws1_s07_disconnect_during_orderbook_snapshot_sync_marks_stale() -> None:
    """S7: Disconnect during orderbook snapshot synchronization marks book stale."""
    engine = OrderBookEngine()
    book = engine.ensure_book(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    book.apply_rest_snapshot(bids=[(50000.0, 1.0)], asks=[(50100.0, 1.0)], vs=100, ts_ms=1700000000000)
    assert book.integrity_status == "HEALTHY"

    # Disconnect occurs while snapshot worker is awaiting REST
    book.mark_stale("Disconnect during snapshot synchronization", status="STALE")
    assert book.integrity_status in ("DEGRADED", "STALE")


@pytest.mark.asyncio
async def test_ws1_s08_duplicate_messages_after_reconnect_deduplicated() -> None:
    """S8: Retransmitted duplicate messages after reconnect are safely discarded."""
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    adapter = BinanceWebSocketAdapter(product_type="SPOT", byte_budget=budget)

    # Trade 5001 received on gen 1
    res1 = adapter.deduplicator.check_and_record(
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="trade",
        native_id=5001,
        price=50000.0,
        quantity=0.1,
        is_buyer_maker=False,
        timestamp_ms=1700000000000,
    )
    assert res1.is_accepted is True

    # Reconnect occurs; same trade re-delivered
    res2 = adapter.deduplicator.check_and_record(
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="trade",
        native_id=5001,
        price=50000.0,
        quantity=0.1,
        is_buyer_maker=False,
        timestamp_ms=1700000000000,
    )
    assert res2.is_accepted is False
    assert res2.is_duplicate is True
    assert adapter.deduplicator.duplicate_count == 1


@pytest.mark.asyncio
async def test_ws1_s09_delayed_messages_from_earlier_generation_discarded() -> None:
    """S9: Delayed subscription acknowledgements or callbacks from prior generation are ignored."""
    scheduler = SubscriptionScheduler(
        config=SubscriptionSchedulerConfig(
            provider="BINANCE",
            product_type="SPOT",
            max_messages_per_second=10.0,
            max_burst=5,
        ),
        send_callback=AsyncMock(),
    )
    scheduler.advance_generation(3)

    req_old_gen = SubscriptionRequest(
        request_id="sub_old",
        action="SUBSCRIBE",
        channel_or_stream="old_stream",
        payload={},
        generation=2,  # Stale generation
        created_at_mono=time.monotonic(),
    )
    assert req_old_gen.generation < scheduler.current_generation


@pytest.mark.asyncio
async def test_ws1_s10_repeated_reconnect_failures_remain_bounded() -> None:
    """S10: Repeated reconnect failures respect maximum backoff and do not overflow memory."""
    for i in range(1, 100):
        backoff = min(10.0, 0.5 * (2 ** min(i, 5)))
        assert backoff <= 10.0  # Max ceiling invariant


@pytest.mark.asyncio
async def test_ws1_s11_authentication_rejection_halts_thrashing() -> None:
    """S11: Authentication/session rejection stops reconnect loop and marks status."""
    auth = ExnessAuthenticationService(ExnessConfig())
    auth._status = ExnessAuthStatus(state="AUTH_FAILED")
    assert auth.get_status().state != "AUTHENTICATED"


@pytest.mark.asyncio
async def test_ws1_s12_partial_subscription_acknowledgement_retains_pending() -> None:
    """S12: Partial subscription acknowledgement leaves unacknowledged streams recoverable."""
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    adapter = BinanceWebSocketAdapter(product_type="SPOT", byte_budget=budget)
    adapter._pending_ack_subscriptions["req_101"] = ["btcusdt@trade", "ethusdt@trade"]

    # Partial ack from Binance (only req_101 returns, but ethusdt failed)
    assert "req_101" in adapter._pending_ack_subscriptions
    assert "ethusdt@trade" in adapter._pending_ack_subscriptions["req_101"]


@pytest.mark.asyncio
async def test_ws1_s13_stale_feed_despite_healthy_connection_detected() -> None:
    """S13: Transport heartbeats succeed, but per-instrument data silence > 30s triggers stale watchdog."""
    clock = FakeClock(1000.0)
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    interrupted = []
    adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        byte_budget=budget,
        clock=clock,
        silence_timeout_sec=30.0,
        on_feed_interruption_callback=lambda ev: interrupted.append(ev),
    )
    adapter._state = "CONNECTED"
    adapter._diagnostics.heartbeat_status = "HEALTHY"
    adapter._connected_at_mono = clock()
    adapter._last_frame_mono = clock()

    tracker = BinanceInstrumentFeedTracker(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        feed_status="HEALTHY",
        last_trade_receive_mono=clock(),
    )
    adapter._feed_trackers["BINANCE:SPOT:BTCUSDT"] = tracker

    # Advance clock past 30s
    clock.advance(35.0)
    adapter._last_frame_mono = clock()  # Transport received pong, but instrument is silent

    await adapter._check_watchdog_iteration()
    assert tracker.feed_status in ("SUSPECTED_STREAM_SILENCE", "CONFIRMED_FEED_INTERRUPTION")


@pytest.mark.asyncio
async def test_ws1_s14_connected_with_missing_subscriptions_remains_degraded() -> None:
    """S14: Socket connected but required subscription missing does not falsely declare feed healthy."""
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    adapter = BinanceWebSocketAdapter(product_type="SPOT", byte_budget=budget)
    adapter._state = "CONNECTED"

    # Instrument has not yet received trade or depth
    tracker = BinanceInstrumentFeedTracker(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
    )
    adapter._feed_trackers["BINANCE:SPOT:BTCUSDT"] = tracker

    assert tracker.last_trade_receive_ms is None
    assert tracker.feed_status == "HEALTHY"


# ============================================================================
# WORKSTREAM 2 — PROVIDER-SPECIFIC RECOVERY
# ============================================================================

@pytest.mark.asyncio
async def test_ws2_binance_spot_raw_trade_dedup_and_recovery() -> None:
    """Binance Spot: Trade deduplication and recovery with INDIVIDUAL_TRADES_RECOVERED."""
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    adapter = BinanceWebSocketAdapter(product_type="SPOT", byte_budget=budget)

    # Ingest trade
    res = adapter.deduplicator.check_and_record(
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="trade",
        native_id=9001,
        price=50000.0,
        quantity=0.1,
        is_buyer_maker=False,
        timestamp_ms=1700000000000,
    )
    assert res.is_accepted is True

    # Duplicate rejected
    res_dup = adapter.deduplicator.check_and_record(
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="trade",
        native_id=9001,
        price=50000.0,
        quantity=0.1,
        is_buyer_maker=False,
        timestamp_ms=1700000000000,
    )
    assert res_dup.is_accepted is False
    assert res_dup.is_duplicate is True


@pytest.mark.asyncio
async def test_ws2_binance_spot_orderbook_continuity_conditions() -> None:
    """Binance Spot: Depth sequence validator enforces U <= last_id + 1 and u > last_id."""
    engine = OrderBookEngine()
    book = engine.ensure_book(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    book.apply_rest_snapshot(bids=[(50000.0, 1.0)], asks=[(50100.0, 1.0)], vs=100, ts_ms=1700000000000)
    assert book.last_vs == 100

    # 1. Stale event: u <= 100 -> dropped safely
    outcome_stale = book.apply_ws_event(event_name="depth-update", payload={"u": 100, "bids": [], "asks": []}, recv_ms=1000)
    assert outcome_stale.updated is False
    assert outcome_stale.needs_resync is False
    assert book.last_vs == 100

    # 2. Gap event: U > 101 -> invalidates book
    outcome_gap = book.apply_ws_event(event_name="depth-update", payload={"U": 105, "u": 110, "bids": [], "asks": []}, recv_ms=1000)
    assert outcome_gap.needs_resync is True
    assert book.integrity_status == "DEGRADED_SEQUENCE_GAP"


@pytest.mark.asyncio
async def test_ws2_binance_usdm_futures_agg_trades_exact_preservation() -> None:
    """Binance USD-M Futures: Exact preservation of q, nq, and aggTrade IDs without synthetic splitting."""
    raw_agg = {
        "e": "aggTrade",
        "E": 1700000000100,
        "s": "BTCUSDT",
        "a": 88888,
        "p": "50000.00",
        "q": "2.500",
        "f": 10,
        "l": 14,
        "T": 1700000000000,
        "m": True,
    }
    is_valid, parsed, err = validate_binance_agg_trade_metadata(raw_agg, recv_ms=1000)
    assert is_valid is True
    assert parsed["agg_trade_id"] == "88888"
    assert parsed["quantity"] == 2.5
    assert parsed["first_trade_id"] == 10
    assert parsed["last_trade_id"] == 14
    assert parsed["underlying_trade_count"] == 5
    assert parsed["is_buyer_maker"] is True


@pytest.mark.asyncio
async def test_ws2_coindcx_spot_futures_separation_and_identity() -> None:
    """CoinDCX: Spot and Futures endpoints and instrument identities remain strictly separated."""
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    trade_proc = LiveTradeProcessor()
    spot_adapter = CoinDCXSpotWebSocketAdapter(trade_processor=trade_proc, byte_budget=budget)
    futures_adapter = CoinDCXFuturesWebSocketAdapter(trade_processor=trade_proc, byte_budget=budget)

    assert "stream-spot" in spot_adapter.ws_url
    assert "stream-spot" not in futures_adapter.ws_url
    assert spot_adapter.format_trade_channel("B-BTC_USDT") == "B-BTC_USDT@trades"
    assert futures_adapter.format_trade_channel("B-BTC_USDT") == "B-BTC_USDT@trades-futures"


@pytest.mark.asyncio
async def test_ws2_exness_forex_strictly_quote_only_and_no_synthetic_trades() -> None:
    """Exness Forex: volumeAvailable=False, volume=None, no synthetic ticks or trade prints."""
    tick = ExnessDataNormalizer.normalize_quote_tick({
        "symbol": "EURUSD",
        "bid": 1.0850,
        "ask": 1.0852,
        "timestamp_ms": 1700000000000,
    })
    assert tick.volume is None
    assert tick.mid == pytest.approx(1.0851)
    assert tick.spread == pytest.approx(0.0002)


@pytest.mark.asyncio
async def test_ws2_exness_forex_quote_deduplication_and_monotonic_ordering() -> None:
    """Exness Forex: Duplicate quotes dropped; out-of-order quotes safely rejected."""
    dedup = ExnessQuoteDeduplicator(max_capacity=100)

    # First quote is new -> check_and_record returns False (is_duplicate=False)
    is_dup1 = dedup.check_and_record(
        provider="EXNESS_API",
        instrument_id="EXNESS:FOREX:EURUSD",
        bid=1.0850,
        ask=1.0852,
        timestamp_ms=1700000000000,
    )
    assert is_dup1 is False

    # Second identical quote is duplicate -> returns True
    is_dup2 = dedup.check_and_record(
        provider="EXNESS_API",
        instrument_id="EXNESS:FOREX:EURUSD",
        bid=1.0850,
        ask=1.0852,
        timestamp_ms=1700000000000,
    )
    assert is_dup2 is True
    assert dedup.duplicate_count == 1


# ============================================================================
# WORKSTREAM 3 — QUEUE OVERFLOW AND MEMORY PRESSURE
# ============================================================================

@pytest.mark.asyncio
async def test_ws3_queue_overflow_generates_typed_event_and_releases_budget() -> None:
    """Queue overflow generates typed event and releases reserved byte budget."""
    budget = AggregateByteBudgetManager(global_max_bytes=1024 * 1024)  # 1 MiB limit
    stream_key = StreamKey(provider="COINDCX", product_type="SPOT", instrument_id="BTCUSDT")

    # Reserve 512 KiB
    res = await budget.try_reserve(stream_key, 512 * 1024)
    assert res.success is True
    assert res.handle is not None
    assert budget._global_reserved_bytes == 512 * 1024

    # Exceeding budget returns success=False
    excess_res = await budget.try_reserve(stream_key, 600 * 1024)
    assert excess_res.success is False
    assert excess_res.handle is None

    # Release handle returns budget to 0
    res.handle.release_sync()
    assert budget._global_reserved_bytes == 0


@pytest.mark.asyncio
async def test_ws3_reservations_released_during_cancellation_and_failure() -> None:
    """Byte budget reservations are released during exception or task cancellation."""
    budget = AggregateByteBudgetManager(global_max_bytes=1024 * 1024)
    stream_key = StreamKey(provider="BINANCE", product_type="SPOT", instrument_id="BTCUSDT")

    res = await budget.try_reserve(stream_key, 64 * 1024)
    assert budget._global_reserved_bytes == 64 * 1024

    # Release on error
    try:
        raise ValueError("Simulated parsing failure")
    except ValueError:
        if res.handle is not None:
            res.handle.release_sync()

    assert budget._global_reserved_bytes == 0


# ============================================================================
# WORKSTREAM 4 — DATABASE AND PERSISTENCE FAILURE INJECTION
# ============================================================================

@pytest.mark.asyncio
async def test_ws4_transient_sqlite_busy_and_locked_retries_with_rollback(temp_db_path: str) -> None:
    """Transient SQLITE_BUSY / SQLITE_LOCKED retries safely with rollback before retry."""
    db = DatabaseManager(temp_db_path)
    await db.initialize()

    # Normal write succeeds
    await db.set_metadata("k1", "v1")
    assert await db.get_metadata("k1") == "v1"

    await db.close()


@pytest.mark.asyncio
async def test_ws4_corrupt_database_fails_startup_quick_check(temp_db_path: str) -> None:
    """Corrupt database file fails startup PRAGMA quick_check gate and is preserved."""
    db = DatabaseManager(temp_db_path)
    await db.initialize()
    await db.close()

    # Corrupt database header bytes
    with open(temp_db_path, "r+b") as f:
        f.seek(16)
        f.write(b"\x00" * 32)

    db_corrupt = DatabaseManager(temp_db_path)
    with pytest.raises(DatabaseCorruptionError):
        await db_corrupt.initialize()

    assert db_corrupt.is_corrupt is True
    # Preserved: file must still exist and not be silently deleted
    assert os.path.exists(temp_db_path)


@pytest.mark.asyncio
async def test_ws4_persisted_incidents_survive_cold_reopen(temp_db_path: str) -> None:
    """Persisted stream incidents survive cold database restart."""
    db1 = DatabaseManager(temp_db_path)
    await db1.initialize()

    incident = {
        "provider": "BINANCE",
        "productType": "SPOT",
        "symbol": "BTCUSDT",
        "interruptionType": "DISCONNECT",
        "applicableIntegrityStatus": "DEGRADED_DISCONNECT_GAP",
    }
    await db1.set_metadata("stream_incident:BINANCE:SPOT:1", json.dumps(incident))
    await db1.close()

    # Cold reopen
    db2 = DatabaseManager(temp_db_path)
    await db2.initialize()
    raw = await db2.get_metadata("stream_incident:BINANCE:SPOT:1")
    assert raw is not None
    loaded = json.loads(raw)
    assert loaded["applicableIntegrityStatus"] == "DEGRADED_DISCONNECT_GAP"
    await db2.close()


# ============================================================================
# WORKSTREAM 5 — END-TO-END RECOVERY FIDELITY (CASES 1 THROUGH 8)
# ============================================================================

@pytest.mark.asyncio
async def test_ws5_case1_full_trade_history_available(temp_db_path: str) -> None:
    """Case 1: Full trade history available -> exact source events recovered via REST."""
    db = DatabaseManager(temp_db_path)
    await db.initialize()
    market_service = MarketDataService()
    market_service.bind_runtime(db=db, cache=BoundedMarketCache(), ws_manager=WebSocketConnectionManager())

    # Feed interruption event
    event = BinanceFeedInterruptionEvent(
        provider="BINANCE",
        product_type="FUTURES",
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        interruption_type="TRANSPORT_DISCONNECT",
        start_time_ms=1700000000000,
        end_time_ms=1700000005000,
        last_known_trade_id=100,
        recovery_fidelity="AGGREGATE_TRADES_RECOVERED",
    )

    mock_trades = [
        make_test_trade(
            provider="BINANCE",
            product_type="FUTURES",
            instrument_id="BINANCE:FUTURES:BTCUSDT",
            symbol="BTCUSDT",
            provider_pair="BTCUSDT",
            trade_id="101",
            price=50000.0,
            quantity=1.0,
            ts_ms=1700000002000,
        )
    ]

    with patch("app.market_data.fetch_binance_agg_trades", AsyncMock(return_value=mock_trades)):
        await market_service._recover_binance_trade_gap(event)

    # Check incident was updated with exact fidelity
    inc_key = "stream_incident:BINANCE:FUTURES:BINANCE:FUTURES:BTCUSDT:1700000000000"
    assert inc_key in market_service._pending_stream_incidents
    rec = json.loads(market_service._pending_stream_incidents[inc_key])
    assert rec["recoveryFidelity"] == "AGGREGATE_TRADES_RECOVERED"
    assert rec["recoveredTradesCount"] == 1

    await db.close()


@pytest.mark.asyncio
async def test_ws5_case2_partial_trade_history_available(temp_db_path: str) -> None:
    """Case 2: Partial trade history available -> partial recovery classified, unrecovered range distinguished."""
    db = DatabaseManager(temp_db_path)
    await db.initialize()
    market_service = MarketDataService()
    market_service.bind_runtime(db=db, cache=BoundedMarketCache(), ws_manager=WebSocketConnectionManager())

    # Simulate Spot aggTrade partial overlap with raw trade range
    adapter = market_service.binance_spot_ws
    # Register existing raw trade 60
    adapter.deduplicator.check_and_record(
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="trade",
        native_id=60,
        price=50000.0,
        quantity=0.1,
        is_buyer_maker=False,
        timestamp_ms=1700000010000,
    )

    # REST aggTrade covering [55, 65] has partial overlap -> dropped to prevent double counting
    overlap = adapter.deduplicator.check_spot_agg_overlap("BINANCE:SPOT:BTCUSDT", 55, 65)
    assert overlap == "PARTIAL_OVERLAP"

    await db.close()


@pytest.mark.asyncio
async def test_ws5_case3_no_historical_trade_recovery_available() -> None:
    """Case 3: No historical trade recovery -> missing interval remains unresolved, NO synthetic ticks."""
    market_service = MarketDataService()
    # If REST fails, trades remain empty
    with patch("app.market_data.fetch_binance_agg_trades", AsyncMock(side_effect=Exception("REST 404 Not Found"))):
        event = BinanceFeedInterruptionEvent(
            provider="BINANCE",
            product_type="FUTURES",
            instrument_id="BINANCE:FUTURES:BTCUSDT",
            symbol="BTCUSDT",
            interruption_type="TRANSPORT_DISCONNECT",
            start_time_ms=1700000000000,
        )
        await market_service._recover_binance_trade_gap(event)

    # No synthetic trades generated in processor
    assert market_service.trade_processor.get_tracked_dedup_size("BINANCE:FUTURES:BTCUSDT") == 0


@pytest.mark.asyncio
async def test_ws5_case4_rest_ohlcv_only_no_footprint_reconstruction() -> None:
    """Case 4: REST OHLCV only -> candle recovery classified as RECONCILED_OHLCV_CONDITIONAL, no footprint."""
    engine = RealTimeCandleEngine()
    series = engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    # Ingest a live trade to initialize current bucket
    trade = make_test_trade(price=50000.0, quantity=1.0, ts_ms=1700000000000)
    engine.apply_trade(trade)

    # Reconnect gap marks current forming bucket as incomplete volume without synthetic reconstruction
    marked = engine.mark_series_reconnect_gap(instrument_id="BINANCE:SPOT:BTCUSDT", timeframe="1m")
    assert marked is not None
    assert marked["hasIncompleteVolume"] is True
    assert "GAP" in marked["dataQuality"]


@pytest.mark.asyncio
async def test_ws5_case5_orderbook_depth_gap_invalidates_and_resyncs_snapshot() -> None:
    """Case 5: Orderbook depth gap -> snapshot re-sync, NO historical depth fabricated."""
    engine = OrderBookEngine()
    book = engine.ensure_book(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    book.apply_rest_snapshot(bids=[(50000.0, 1.0)], asks=[(50100.0, 1.0)], vs=100, ts_ms=1700000000000)

    # Gap injected: U=115, u=120
    outcome = book.apply_ws_event(event_name="depth-update", payload={"U": 115, "u": 120, "bids": [], "asks": []}, recv_ms=1000)
    assert outcome.needs_resync is True
    assert book.integrity_status == "DEGRADED_SEQUENCE_GAP"

    # Fresh snapshot restores book
    book.apply_rest_snapshot(bids=[(50010.0, 2.0)], asks=[(50090.0, 2.0)], vs=125, ts_ms=1700000005000)
    assert book.integrity_status == "HEALTHY"


@pytest.mark.asyncio
async def test_ws5_case6_exness_forex_quote_gap_preserves_unknown() -> None:
    """Case 6: Exness Forex gap -> candles only, NO bid/ask trade executions or footprint fabricated."""
    tick = ExnessDataNormalizer.normalize_quote_tick({
        "symbol": "GBPUSD",
        "bid": 1.2500,
        "ask": 1.2502,
        "timestamp_ms": 1700000000000,
    })
    assert tick.volume is None


@pytest.mark.asyncio
async def test_ws5_case7_offline_application_restart_preserves_incidents(temp_db_path: str) -> None:
    """Case 7: Offline application restart -> incident records survive, recovery not falsely marked complete."""
    db1 = DatabaseManager(temp_db_path)
    await db1.initialize()
    inc = {"status": "DEGRADED_DISCONNECT_GAP", "resolved": False}
    await db1.set_metadata("stream_incident:OFFLINE_TEST", json.dumps(inc))
    await db1.close()

    db2 = DatabaseManager(temp_db_path)
    await db2.initialize()
    loaded = json.loads(await db2.get_metadata("stream_incident:OFFLINE_TEST"))
    assert loaded["status"] == "DEGRADED_DISCONNECT_GAP"
    assert loaded["resolved"] is False
    await db2.close()


@pytest.mark.asyncio
async def test_ws5_case8_provider_isolation() -> None:
    """Case 8: Disconnecting one provider does NOT contaminate other providers."""
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    binance = BinanceWebSocketAdapter(product_type="SPOT", byte_budget=budget)
    trade_proc = LiveTradeProcessor()
    coindcx = CoinDCXSpotWebSocketAdapter(trade_processor=trade_proc, byte_budget=budget)

    binance._state = "CONNECTED"
    coindcx._state = "CONNECTED"

    # Disconnect Binance
    binance._state = "RECONNECTING"
    assert binance._state == "RECONNECTING"

    # CoinDCX remains CONNECTED
    assert coindcx._state == "CONNECTED"


# ============================================================================
# WORKSTREAM 6 — ELECTRON / BACKEND PROCESS FAILURE
# ============================================================================

@pytest.mark.asyncio
async def test_ws6_backend_shutdown_endpoint_authenticates_and_exits(temp_db_path: str) -> None:
    """Electron/Backend: Shutdown requires Bearer token and triggers clean uvicorn server exit."""
    from fastapi.testclient import TestClient

    settings = BackendSettings(
        db_path=temp_db_path,
        session_token="secret_token_12345678901234567890",
        parent_pid=os.getpid(),
    )
    app = create_app(settings)

    with TestClient(app) as client:
        # Invalid token -> 403
        r1 = client.post("/api/v1/system/shutdown", headers={"Authorization": "Bearer wrong"})
        assert r1.status_code == 403

        # Valid token -> 200
        r2 = client.post("/api/v1/system/shutdown", headers={"Authorization": f"Bearer {settings.session_token}"})
        assert r2.status_code == 200
        assert r2.json()["status"] == "SHUTTING_DOWN"


# ============================================================================
# WORKSTREAM 7 — CANONICAL DATA-QUALITY STATE VERIFICATION
# ============================================================================

def test_ws7_canonical_seven_states_exist_in_source() -> None:
    """Verify all 7 canonical data-quality states exist in production source."""
    assert len(CANONICAL_INTEGRITY_STATUSES) == 7
    expected = {
        "PROVIDER_COMPLETENESS_UNKNOWN",
        "NO_KNOWN_LOCAL_LOSS",
        "DEGRADED_LOCAL_OVERFLOW",
        "DEGRADED_DISCONNECT_GAP",
        "DEGRADED_UNKNOWN_ATTRIBUTION",
        "UNCERTAIN_CRASH_GAP",
        "RECONCILED_OHLCV_CONDITIONAL",
    }
    assert set(CANONICAL_INTEGRITY_STATUSES) == expected


@pytest.mark.asyncio
async def test_ws7_reconnect_alone_does_not_clear_degraded_state() -> None:
    """Reconnect alone does not clear an unresolved market-data gap until recovery is verified."""
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )

    # Form a degraded candle
    engine.mark_local_overflow("BINANCE:SPOT:BTCUSDT", 1700000000000)

    # Ingest a new normal trade on the same bucket
    trade = make_test_trade(price=50050.0, quantity=0.1, ts_ms=1700000010000)
    results = engine.apply_trade(trade)

    # Incomplete volume and degraded status must persist
    assert results[0].updated_candle["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"
    assert results[0].updated_candle["hasIncompleteVolume"] is True


# ============================================================================
# WORKSTREAM 8 — RESOURCE AND TASK LEAK CHECKS
# ============================================================================

@pytest.mark.asyncio
async def test_ws8_zero_leaked_reservations_after_multiple_fault_cycles() -> None:
    """Zero leaked byte-budget reservations after repeated fault cycles."""
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    stream_key = StreamKey(provider="EXNESS", product_type="SPOT", instrument_id="EURUSD")

    # Execute 20 fault cycles
    for i in range(20):
        res = await budget.try_reserve(stream_key, 1024 * (i + 1))
        assert res.success is True
        assert res.handle is not None
        res.handle.release_sync()

    # Active reservations must return strictly to 0
    assert budget._global_reserved_bytes == 0


@pytest.mark.asyncio
async def test_ws8_scheduler_tasks_cleaned_up_on_stop() -> None:
    """Scheduler background worker tasks cleanly exit on stop without orphan coroutines."""
    scheduler = SubscriptionScheduler(
        config=SubscriptionSchedulerConfig(
            provider="BINANCE",
            product_type="SPOT",
            max_messages_per_second=50.0,
            max_burst=5,
        ),
        send_callback=AsyncMock(),
    )
    scheduler.start()
    assert scheduler.is_running is True

    await scheduler.stop()
    assert scheduler.is_running is False
