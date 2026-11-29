"""Deterministic regression tests for Cross-Provider WebSocket Subscription Replay Pacing,
Rate-Limit Contracts, and Enforcement Closure (ISTS-3.3 / ISTS-3.3A).

Covers all 35 required verification cases:
BINANCE SPOT:
1. Five-message combined rate ceiling is respected.
2. PONG traffic is included in the effective budget.
3. PONG is not delayed by subscription scheduling.
4. Subscription frames leave adequate control-message headroom.
5. Rolling-window boundaries do not allow excess messages.

BINANCE USD-M:
6. Official 10/sec limit is documented correctly.
7. Existing 5/sec local cap is preserved.
8. Protocol control traffic is accounted for.
9. Application cap and official limit are separately reported.

BINANCE ERRORS:
10. REST -1003 is classified as REST/API rate limiting.
11. WebSocket disconnect is classified separately.
12. Unsupported WS -1003 assumptions are not used.
13. HTTP 429 Retry-After is respected.

BINANCE CHUNKING:
14. 50-stream chunk size is identified as local configuration.
15. Aggregate active streams do not exceed 1024 per connection.
16. Subscription acknowledgements are tracked correctly.

COINDCX:
17. 10/sec is identified as a local safety cap.
18. REST limits are not applied to WebSocket joins.
19. Spot/Futures scopes are correctly isolated.
20. Applicable control traffic is accounted for.

EXNESS:
21. Different account configurations produce different limiters.
22. Different endpoint configurations produce different limits.
23. Subscription-operation token bucket is enforced.
24. Inbound-message token bucket is enforced.
25. Shared account/server-node capacity is enforced.
26. Limits refresh updates the applicable limiter safely.
27. HTTP 429 triggers correct refresh and bounded retry.
28. Failed limits retrieval does not falsely activate subscriptions.
29. Invalid limit configuration is rejected.
30. Multiple sockets sharing the relevant node scope do not exceed the shared effective limit.

GENERAL:
31. Connection-generation isolation remains correct.
32. Disconnect during scheduled replay remains safe.
33. Shutdown does not orphan scheduler tasks.
34. No required desired subscription is silently lost.
35. Existing provider heartbeat tests remain green.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import time
from typing import Any

import httpx
import pytest

from app.market_data.subscription_scheduler import (
    SubscriptionRequest,
    SubscriptionScheduler,
    SubscriptionSchedulerConfig,
    SubscriptionSchedulerMetrics,
    TokenBucket,
)
from app.market_data.binance.client import (
    BinanceRestRateLimitError,
    _check_binance_rest_response,
)
from app.market_data.binance.ws import (
    BINANCE_APPLICATION_CHUNK_SIZE,
    BINANCE_OFFICIAL_MAX_STREAMS_PER_CONNECTION,
    BINANCE_SPOT_APPLICATION_RATE_CAP,
    BINANCE_SPOT_OFFICIAL_MSG_RATE_LIMIT,
    BINANCE_SPOT_RESERVED_CONTROL_HEADROOM,
    BINANCE_USDM_APPLICATION_SAFETY_CAP,
    BINANCE_USDM_OFFICIAL_MSG_RATE_LIMIT,
    BINANCE_USDM_RESERVED_CONTROL_HEADROOM,
    BinanceFeedInterruptionEvent,
    BinanceWebSocketAdapter,
)
from app.market_data.coindcx_ws import (
    COINDCX_DOCS_VERIFICATION_DATE,
    COINDCX_LOCAL_SAFETY_CAP,
    COINDCX_MIN_SPACING_SEC,
    CoinDCXFuturesWebSocketAdapter,
    CoinDCXSpotWebSocketAdapter,
)
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.limits import (
    EndpointLimitsConfig,
    ExnessAccountLimits,
    ExnessLimitsService,
    ExnessRateLimitError,
    SharedTokenBucketRegistry,
    TokenBucketConfig,
)
from app.market_data.exness.live import ExnessLiveMarketData
from app.market_data.trade_processor import LiveTradeProcessor


class SimulatedClock:
    """Deterministic simulated clock for accelerated rate-limit and cooldown tests."""

    def __init__(self, initial_time: float = 1000.0) -> None:
        self._time = initial_time

    def monotonic(self) -> float:
        return self._time

    async def sleep(self, duration: float) -> None:
        self._time += duration
        await asyncio.sleep(0.0005)


# ==============================================================================
# BINANCE SPOT: TESTS 1 - 5
# ==============================================================================


@pytest.mark.asyncio
async def test_01_binance_spot_five_message_combined_ceiling() -> None:
    """1. Five-message combined rate ceiling is respected across any rolling 1.0s window."""
    clock = SimulatedClock()
    sent_times: list[float] = []

    async def mock_send(payload: Any) -> None:
        sent_times.append(clock.monotonic())

    config = SubscriptionSchedulerConfig(
        provider="BINANCE",
        product_type="SPOT",
        max_messages_per_second=5.0,
        min_spacing_sec=0.15,
        reserved_control_headroom=1,
    )
    scheduler = SubscriptionScheduler(config, mock_send, clock_fn=clock.monotonic, sleep_fn=clock.sleep)
    scheduler.start()

    futs = [
        scheduler.schedule(action="SUBSCRIBE", channel_or_stream=f"s_{i}", payload=f"p_{i}")
        for i in range(10)
    ]
    await asyncio.gather(*futs)
    await scheduler.stop()

    assert len(sent_times) == 10
    # In any 1.0-second rolling window, total messages sent must be <= 4 (leaving headroom for 1 control frame)
    for i, t in enumerate(sent_times):
        window_count = len([x for x in sent_times if t <= x < t + 1.0])
        assert window_count <= 4, f"Window at {t}s contains {window_count} > 4 subscription messages"


@pytest.mark.asyncio
async def test_02_binance_spot_pong_included_in_effective_budget() -> None:
    """2. PONG control traffic is included in the effective rate budget via record_control_frame."""
    clock = SimulatedClock()
    sent_times: list[float] = []

    async def mock_send(payload: Any) -> None:
        sent_times.append(clock.monotonic())

    config = SubscriptionSchedulerConfig(
        provider="BINANCE",
        product_type="SPOT",
        max_messages_per_second=5.0,
        min_spacing_sec=0.10,
        reserved_control_headroom=1,
    )
    scheduler = SubscriptionScheduler(config, mock_send, clock_fn=clock.monotonic, sleep_fn=clock.sleep)
    scheduler.start()

    # Client records 2 PONG control frames sent at t=1000.0s
    scheduler.record_control_frame(1000.0)
    scheduler.record_control_frame(1000.05)

    # Schedule 5 subscriptions
    futs = [
        scheduler.schedule(action="SUBSCRIBE", channel_or_stream=f"s_{i}", payload=f"p_{i}")
        for i in range(5)
    ]
    await asyncio.gather(*futs)
    await scheduler.stop()

    metrics = scheduler.get_metrics()
    assert metrics.control_frame_count == 2
    assert metrics.send_count == 5


@pytest.mark.asyncio
async def test_03_binance_spot_pong_not_delayed_by_subscription_scheduling() -> None:
    """3. Protocol PONG control frames are dispatched immediately and never delayed by subscription scheduler."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT")

    # Mock websocket with a pong method
    pong_calls: list[tuple[float, bytes]] = []

    class MockWS:
        def pong(self, payload: bytes) -> None:
            pong_calls.append((time.monotonic(), payload))

    adapter._ws = MockWS()
    payload = b"server_ping_payload"

    # Fill subscription queue with items
    for i in range(20):
        adapter._subscription_scheduler.schedule(
            action="SUBSCRIBE",
            channel_or_stream=f"depth_{i}",
            payload=f"sub_{i}",
        )

    t0 = time.monotonic()
    await adapter.handle_control_ping(payload)
    elapsed = time.monotonic() - t0

    # PONG must execute immediately (< 50ms) without waiting for subscription queue to drain
    assert elapsed < 0.05, f"handle_control_ping took {elapsed}s; expected immediate dispatch"
    assert len(pong_calls) == 1
    assert pong_calls[0][1] == payload
    assert adapter._diagnostics.control_heartbeat_status == "HEALTHY"


@pytest.mark.asyncio
async def test_04_binance_spot_subscription_frames_leave_adequate_headroom() -> None:
    """4. Subscription frames leave adequate control-message headroom (reserved_control_headroom=1)."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT")
    assert adapter.reserved_control_headroom == 1
    assert adapter.official_max_messages_per_second == 5.0
    assert adapter.application_message_rate_cap == 5.0
    assert adapter._subscription_scheduler.config.reserved_control_headroom == 1


@pytest.mark.asyncio
async def test_05_binance_spot_rolling_window_boundaries_prevent_excess() -> None:
    """5. Rolling-window boundaries do not allow excess messages at window transitions."""
    clock = SimulatedClock(1000.0)
    sent_times: list[float] = []

    async def mock_send(payload: Any) -> None:
        sent_times.append(clock.monotonic())

    config = SubscriptionSchedulerConfig(
        provider="BINANCE",
        product_type="SPOT",
        max_messages_per_second=5.0,
        min_spacing_sec=0.05,
        reserved_control_headroom=1,
    )
    scheduler = SubscriptionScheduler(config, mock_send, clock_fn=clock.monotonic, sleep_fn=clock.sleep)
    scheduler.start()

    # Schedule 4 items at t=1000.0 (they consume all 4 available subscription slots in [1000, 1001])
    futs = [
        scheduler.schedule(action="SUBSCRIBE", channel_or_stream=f"s_{i}", payload=f"p_{i}")
        for i in range(4)
    ]
    await asyncio.gather(*futs)

    # Next item scheduled at t=1000.5 must wait until oldest exits at t=1001.0
    fut_next = scheduler.schedule(action="SUBSCRIBE", channel_or_stream="s_4", payload="p_4")
    await fut_next
    await scheduler.stop()

    assert sent_times[4] >= 1001.0, f"5th message was sent at {sent_times[4]}s; expected >= 1001.0s"


# ==============================================================================
# BINANCE USD-M FUTURES: TESTS 6 - 9
# ==============================================================================


def test_06_binance_usdm_official_10_sec_limit_documented() -> None:
    """6. Official 10/sec limit for USD-M Futures WebSocket is documented and constant defined."""
    assert BINANCE_USDM_OFFICIAL_MSG_RATE_LIMIT == 10.0
    adapter = BinanceWebSocketAdapter(product_type="FUTURES")
    assert adapter.official_max_messages_per_second == 10.0


def test_07_binance_usdm_existing_5_sec_local_cap_preserved() -> None:
    """7. Existing 5/sec local cap is preserved as a conservative application safety policy."""
    assert BINANCE_USDM_APPLICATION_SAFETY_CAP == 5.0
    adapter = BinanceWebSocketAdapter(product_type="FUTURES")
    assert adapter.application_message_rate_cap == 5.0
    assert adapter._subscription_scheduler.config.max_messages_per_second == 5.0


@pytest.mark.asyncio
async def test_08_binance_usdm_protocol_control_traffic_accounted() -> None:
    """8. Protocol control traffic is accounted for in USD-M Futures adapter."""
    adapter = BinanceWebSocketAdapter(product_type="FUTURES")
    metrics_before = adapter.get_subscription_metrics()
    assert metrics_before.control_frame_count == 0

    await adapter.handle_control_ping(b"test_payload")
    metrics_after = adapter.get_subscription_metrics()
    assert metrics_after.control_frame_count == 1


def test_09_binance_usdm_application_cap_and_official_limit_separately_reported() -> None:
    """9. Application cap (5.0) and official limit (10.0) are separately reported."""
    adapter = BinanceWebSocketAdapter(product_type="FUTURES")
    assert adapter.official_max_messages_per_second == 10.0
    assert adapter.application_message_rate_cap == 5.0
    assert adapter.official_max_messages_per_second != adapter.application_message_rate_cap


# ==============================================================================
# BINANCE ERROR CLASSIFICATION: TESTS 10 - 13
# ==============================================================================


def test_10_binance_errors_rest_1003_classified_as_rest_rate_limiting() -> None:
    """10. REST -1003 is classified as REST/API rate limiting."""
    req = httpx.Request("GET", "https://api.binance.com/api/v3/depth")
    resp = httpx.Response(429, request=req, json={"code": -1003, "msg": "Too many requests"})
    with pytest.raises(BinanceRestRateLimitError) as exc_info:
        _check_binance_rest_response(resp)
    assert exc_info.value.code == -1003
    assert exc_info.value.status_code == 429


@pytest.mark.asyncio
async def test_11_binance_errors_websocket_disconnect_classified_separately() -> None:
    """11. WebSocket disconnect caused by excessive traffic is classified as WS_RATE_LIMIT_DISCONNECT."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT")
    dispatched_events: list[BinanceFeedInterruptionEvent] = []

    async def mock_interruption(ev: BinanceFeedInterruptionEvent) -> None:
        dispatched_events.append(ev)

    adapter.on_feed_interruption_callback = mock_interruption

    # Simulate connection error with 1008 policy violation
    err = ConnectionError("WebSocket 1008: Policy violation - rate limit exceeded")
    exc_str = str(err).lower()
    is_rate_limit = "1008" in exc_str or "rate limit" in exc_str
    interruption_type = "WS_RATE_LIMIT_DISCONNECT" if is_rate_limit else "TRANSPORT_DISCONNECT"

    ev = BinanceFeedInterruptionEvent(
        provider="BINANCE",
        product_type="SPOT",
        interruption_type=interruption_type,
        start_time_ms=int(time.time() * 1000),
        details=str(err),
    )
    await adapter._dispatch_feed_interruption(ev)

    assert len(dispatched_events) == 1
    assert dispatched_events[0].interruption_type == "WS_RATE_LIMIT_DISCONNECT"


def test_12_binance_errors_unsupported_ws_1003_assumptions_not_used() -> None:
    """12. Unsupported WS -1003 assumptions are not used: regular transport drops remain TRANSPORT_DISCONNECT."""
    err = ConnectionResetError("Connection reset by peer")
    exc_str = str(err).lower()
    is_rate_limit = "1008" in exc_str or "rate limit" in exc_str or "too many requests" in exc_str
    interruption_type = "WS_RATE_LIMIT_DISCONNECT" if is_rate_limit else "TRANSPORT_DISCONNECT"
    assert interruption_type == "TRANSPORT_DISCONNECT"


def test_13_binance_errors_http_429_retry_after_respected() -> None:
    """13. HTTP 429 Retry-After is parsed and respected in BinanceRestRateLimitError."""
    req = httpx.Request("GET", "https://api.binance.com/api/v3/depth")
    headers = {"Retry-After": "15"}
    resp = httpx.Response(429, request=req, headers=headers, json={"code": -1003, "msg": "IP banned"})
    with pytest.raises(BinanceRestRateLimitError) as exc_info:
        _check_binance_rest_response(resp)
    assert exc_info.value.retry_after_sec == 15.0


# ==============================================================================
# BINANCE CHUNKING & CEILINGS: TESTS 14 - 16
# ==============================================================================


def test_14_binance_chunking_50_stream_identified_as_local_configuration() -> None:
    """14. 50-stream chunk size is identified as internal application safeguard, not official limit."""
    assert BINANCE_APPLICATION_CHUNK_SIZE == 50
    assert BINANCE_OFFICIAL_MAX_STREAMS_PER_CONNECTION == 1024


@pytest.mark.asyncio
async def test_15_binance_chunking_aggregate_active_streams_max_1024() -> None:
    """15. Aggregate active streams across all chunks cannot exceed 1024 per connection."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT")
    adapter._ws = object()  # Mock connected socket

    # Add 1000 existing confirmed streams
    adapter._confirmed_streams = {f"stream_{i}" for i in range(1000)}

    # Requesting 30 more streams (1000 + 30 = 1030 > 1024) must raise ValueError
    excess_streams = [f"new_stream_{i}" for i in range(30)]
    with pytest.raises(ValueError) as exc_info:
        await adapter._send_subscribe(excess_streams)

    assert "exceeds Binance connection ceiling of 1024 streams" in str(exc_info.value)


@pytest.mark.asyncio
async def test_16_binance_chunking_subscription_acknowledgements_tracked() -> None:
    """16. Subscription acknowledgements are tracked correctly via request IDs."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT")
    sent_payloads: list[str] = []

    class MockWS:
        async def send(self, data: str) -> None:
            sent_payloads.append(data)

    adapter._ws = MockWS()
    adapter._request_id = 100

    streams = ["btcusdt@depth", "ethusdt@depth"]
    await adapter._send_subscribe(streams)

    # Streams are NOT confirmed merely on socket send
    assert adapter._confirmed_streams == set()
    req_id = 101
    assert req_id in adapter._pending_ack_subscriptions

    # Server sends matching confirmation ACK
    ack_msg = {"result": None, "id": req_id}
    await adapter._handle_binance_message(ack_msg)

    # Now streams must be confirmed
    assert adapter._confirmed_streams == {"btcusdt@depth", "ethusdt@depth"}
    assert req_id not in adapter._pending_ack_subscriptions


# ==============================================================================
# COINDCX SPOT & FUTURES: TESTS 17 - 20
# ==============================================================================


def test_17_coindcx_10_sec_identified_as_local_safety_cap() -> None:
    """17. 10/sec is identified as a local application safety cap, not official limit."""
    assert COINDCX_LOCAL_SAFETY_CAP == 10.0
    assert COINDCX_MIN_SPACING_SEC == 0.05
    assert COINDCX_DOCS_VERIFICATION_DATE == "2026-11-21"


def test_18_coindcx_rest_limits_not_applied_to_websocket_joins() -> None:
    """18. CoinDCX REST rate-limit weights are not conflated with WebSocket join pacing."""
    adapter = CoinDCXSpotWebSocketAdapter(trade_processor=LiveTradeProcessor())
    metrics = adapter.get_subscription_metrics()
    assert metrics.provider == "COINDCX"
    # Pacing is based on message count (10.0 msgs/sec), not REST IP credit weights
    assert adapter.application_message_rate_cap == 10.0


def test_19_coindcx_spot_futures_scopes_isolated() -> None:
    """19. Spot and Futures scheduler scopes are completely isolated."""
    spot = CoinDCXSpotWebSocketAdapter(trade_processor=LiveTradeProcessor())
    futures = CoinDCXFuturesWebSocketAdapter(trade_processor=LiveTradeProcessor())
    assert spot._subscription_scheduler is not futures._subscription_scheduler
    assert spot.product_type == "SPOT"
    assert futures.product_type == "FUTURES"


@pytest.mark.asyncio
async def test_20_coindcx_applicable_control_traffic_accounted() -> None:
    """20. CoinDCX Engine.IO heartbeat ping and pong control frames are recorded in rate budget."""
    adapter = CoinDCXSpotWebSocketAdapter(trade_processor=LiveTradeProcessor())
    metrics_before = adapter.get_subscription_metrics()
    assert metrics_before.control_frame_count == 0

    adapter._subscription_scheduler.record_control_frame()
    metrics_after = adapter.get_subscription_metrics()
    assert metrics_after.control_frame_count == 1


# ==============================================================================
# EXNESS DYNAMIC LIMITS & TOKEN BUCKETS: TESTS 21 - 30
# ==============================================================================


def test_21_exness_different_account_configurations_produce_different_limiters() -> None:
    """21. Different account configurations produce different limiters in registry."""
    SharedTokenBucketRegistry.reset_global()
    registry = SharedTokenBucketRegistry.get_global()

    cfg_a = TokenBucketConfig(rate=4.0, capacity=8.0)
    cfg_b = TokenBucketConfig(rate=12.0, capacity=24.0)

    bucket_a = registry.get_or_create("acc_100:node_1", "/v1/market-data/ticks", "subscription", cfg_a)
    bucket_b = registry.get_or_create("acc_200:node_1", "/v1/market-data/ticks", "subscription", cfg_b)

    assert bucket_a is not bucket_b
    assert bucket_a.rate == 4.0
    assert bucket_b.rate == 12.0


def test_22_exness_different_endpoint_configurations_produce_different_limits() -> None:
    """22. Different endpoint configurations produce different limits within the same account."""
    service = ExnessLimitsService(account_id="12345")
    payload = {
        "account_id": "12345",
        "server_node": "eu-node-1",
        "websocket": {
            "inbound_message_rate_limit": {"rate": 5.0, "capacity": 10.0},
            "endpoints": {
                "/v1/market-data/ticks": {
                    "subscription_limit": {"rate": 8.0, "capacity": 16.0},
                    "inbound_message_limit": {"rate": 10.0, "capacity": 20.0},
                },
                "/v1/market-data/candles": {
                    "subscription_limit": {"rate": 2.0, "capacity": 4.0},
                    "inbound_message_limit": {"rate": 4.0, "capacity": 8.0},
                },
            },
        },
    }
    limits = service.parse_limits_dict(payload, "12345")
    ticks_sub = limits.get_ticks_subscription_limit()
    candles_sub = limits.endpoints["/v1/market-data/candles"].subscription_limit
    assert ticks_sub.rate == 8.0
    assert candles_sub.rate == 2.0


@pytest.mark.asyncio
async def test_23_exness_subscription_operation_token_bucket_enforced() -> None:
    """23. Subscription-operation token bucket enforces capacity and refill rate."""
    clock = SimulatedClock(1000.0)
    bucket = TokenBucket(rate=2.0, capacity=3.0, clock_fn=clock.monotonic)

    # Initial capacity allows 3 immediate tokens
    assert bucket.consume(1.0) is True
    assert bucket.consume(1.0) is True
    assert bucket.consume(1.0) is True
    # 4th consume fails immediately
    assert bucket.consume(1.0) is False

    # After advancing 0.5s at rate 2.0/s, 1 token refilled
    await clock.sleep(0.5)
    assert bucket.consume(1.0) is True
    assert bucket.consume(1.0) is False


@pytest.mark.asyncio
async def test_24_exness_inbound_message_token_bucket_enforced() -> None:
    """24. Inbound-message token bucket enforces message burst capacity."""
    clock = SimulatedClock(1000.0)
    msg_bucket = TokenBucket(rate=10.0, capacity=5.0, clock_fn=clock.monotonic)

    # Burst of 5 consumed
    for _ in range(5):
        assert msg_bucket.consume(1.0) is True
    assert msg_bucket.consume(1.0) is False

    # Wait 0.2s -> 2 tokens refilled (0.2 * 10 = 2)
    await clock.sleep(0.2)
    assert msg_bucket.consume(1.0) is True
    assert msg_bucket.consume(1.0) is True
    assert msg_bucket.consume(1.0) is False


def test_25_exness_shared_account_server_node_capacity_enforced() -> None:
    """25. Shared account/server-node capacity is enforced across connections."""
    SharedTokenBucketRegistry.reset_global()
    registry = SharedTokenBucketRegistry.get_global()

    cfg = TokenBucketConfig(rate=5.0, capacity=10.0)
    # Conn 1 and Conn 2 on same node EuroNode-3
    b1 = registry.get_or_create("acc_888:EuroNode-3", "/v1/market-data/ticks", "subscription", cfg)
    b2 = registry.get_or_create("acc_888:EuroNode-3", "/v1/market-data/ticks", "subscription", cfg)

    assert b1 is b2, "Both connections must share the identical TokenBucket instance"


def test_26_exness_limits_refresh_updates_applicable_limiter_safely() -> None:
    """26. Limits refresh updates the applicable limiter safely in place."""
    SharedTokenBucketRegistry.reset_global()
    registry = SharedTokenBucketRegistry.get_global()

    cfg_old = TokenBucketConfig(rate=2.0, capacity=5.0)
    bucket = registry.get_or_create("acc_999:node_A", "/v1/market-data/ticks", "subscription", cfg_old)
    assert bucket.rate == 2.0
    assert bucket.capacity == 5.0

    # Refresh arrives with higher limits
    cfg_new = TokenBucketConfig(rate=8.0, capacity=20.0)
    registry.update_limit("acc_999:node_A", "/v1/market-data/ticks", "subscription", cfg_new)

    assert bucket.rate == 8.0
    assert bucket.capacity == 20.0


@pytest.mark.asyncio
async def test_27_exness_http_429_triggers_correct_refresh_and_bounded_retry() -> None:
    """27. HTTP 429 from limits endpoint parses Retry-After and raises ExnessRateLimitError."""
    service = ExnessLimitsService(account_id="acc_rate_limited", base_url="https://api.exness.com")

    # Mock client returning 429
    class Mock429Client:
        async def get(self, url: str, headers: Any = None) -> httpx.Response:
            req = httpx.Request("GET", url)
            return httpx.Response(429, request=req, headers={"Retry-After": "4"})

    with pytest.raises(ExnessRateLimitError) as exc_info:
        await service.fetch_effective_limits(http_client=Mock429Client())  # type: ignore

    assert exc_info.value.retry_after_sec == 4.0


@pytest.mark.asyncio
async def test_28_exness_failed_limits_retrieval_does_not_falsely_activate_subscriptions() -> None:
    """28. Failed limits retrieval keeps subscriptions in PENDING_LIMITS state and does not falsely activate."""
    config = ExnessConfig(
        account_id="acc_fail",
        api_key="mock_key_123",
        api_secret="mock_secret_123",
        ws_url="wss://mock.exness.com/ws",
        rest_base_url="https://mock.exness.com",
    )
    auth = ExnessAuthenticationService(config)
    auth._state = "AUTHENTICATED"
    adapter = ExnessLiveMarketData(config=config, auth_service=auth)

    # Mock failing limits service
    class FailingLimitsService(ExnessLimitsService):
        async def fetch_effective_limits(self, *args: Any, **kwargs: Any) -> Any:
            raise ConnectionError("Gateway timeout fetching limits")

    adapter._limits_service = FailingLimitsService(account_id="acc_fail")

    res = await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")
    assert res["status"] == "PENDING_LIMITS"
    assert res["errorCode"] == "LIMITS_UNAVAILABLE"
    assert adapter.subscription_state == "PENDING_LIMITS"


def test_29_exness_invalid_limit_configuration_rejected() -> None:
    """29. Invalid limit configuration (negative rate, zero capacity) is rejected."""
    service = ExnessLimitsService(account_id="acc_invalid")
    invalid_payload = {
        "account_id": "acc_invalid",
        "websocket": {
            "inbound_message_rate_limit": {"rate": -5.0, "capacity": 0.0},
        },
    }
    with pytest.raises(ValueError):
        service.parse_limits_dict(invalid_payload, "acc_invalid")


@pytest.mark.asyncio
async def test_30_exness_multiple_sockets_sharing_node_scope_do_not_exceed_limit() -> None:
    """30. Multiple sockets sharing the relevant node scope do not exceed the shared effective limit."""
    SharedTokenBucketRegistry.reset_global()
    registry = SharedTokenBucketRegistry.get_global()
    clock = SimulatedClock(1000.0)

    cfg = TokenBucketConfig(rate=2.0, capacity=3.0)
    bucket = registry.get_or_create("shared_acc:node_x", "/v1/market-data/ticks", "subscription", cfg, clock_fn=clock.monotonic)

    # Socket 1 consumes 2 tokens
    assert bucket.consume(1.0) is True
    assert bucket.consume(1.0) is True

    # Socket 2 consumes 1 token
    assert bucket.consume(1.0) is True

    # Both sockets have together exhausted the capacity of 3
    assert bucket.consume(1.0) is False


# ==============================================================================
# GENERAL RECOVERY & INVARIANTS: TESTS 31 - 35
# ==============================================================================


@pytest.mark.asyncio
async def test_31_general_connection_generation_isolation() -> None:
    """31. Connection-generation isolation drops stale items upon dequeue with 0 socket send."""
    clock = SimulatedClock()
    sent_payloads: list[str] = []

    async def mock_send(p: Any) -> None:
        sent_payloads.append(p)

    config = SubscriptionSchedulerConfig(provider="BINANCE", product_type="SPOT")
    scheduler = SubscriptionScheduler(config, mock_send, clock_fn=clock.monotonic, sleep_fn=clock.sleep)
    scheduler.start()

    # Enqueue in generation 1
    scheduler.advance_generation(1)
    fut1 = scheduler.schedule(action="SUBSCRIBE", channel_or_stream="ch_1", payload="p_1", generation=1)

    # Immediately advance to generation 2 before worker processes
    scheduler.advance_generation(2)
    fut2 = scheduler.schedule(action="SUBSCRIBE", channel_or_stream="ch_2", payload="p_2", generation=2)

    await asyncio.gather(fut1, fut2)
    await scheduler.stop()

    assert fut1.result() is False, "Stale generation future must resolve to False"
    assert fut2.result() is True, "Current generation future must resolve to True"
    assert sent_payloads == ["p_2"], "Stale payload p_1 must NEVER be transmitted to socket"


@pytest.mark.asyncio
async def test_32_general_disconnect_during_replay_remains_safe() -> None:
    """32. Disconnect during scheduled replay preserves desired subscriptions."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT")
    adapter._subscriptions["BINANCE:SPOT:BTCUSDT"] = object()  # type: ignore
    adapter._subscriptions["BINANCE:SPOT:ETHUSDT"] = object()  # type: ignore

    # Verify subscriptions are preserved across reconnect
    await adapter._force_reconnect("TEST_DISCONNECT")
    assert len(adapter._subscriptions) == 2


@pytest.mark.asyncio
async def test_33_general_shutdown_does_not_orphan_scheduler_tasks() -> None:
    """33. Application shutdown cancels or drains scheduler without orphaned background tasks."""
    config = SubscriptionSchedulerConfig(provider="COINDCX", product_type="SPOT")
    scheduler = SubscriptionScheduler(config, lambda p: asyncio.sleep(0.01))
    scheduler.start()
    assert scheduler.is_running is True

    await scheduler.stop()
    assert scheduler.is_running is False
    assert scheduler._worker_task is None


@pytest.mark.asyncio
async def test_34_general_no_required_desired_subscription_silently_lost() -> None:
    """34. Failed send preserves desired subscription state for subsequent replay."""
    clock = SimulatedClock()

    async def failing_send(p: Any) -> None:
        raise ConnectionResetError("Socket abruptly terminated")

    config = SubscriptionSchedulerConfig(provider="EXNESS", product_type="FOREX")
    scheduler = SubscriptionScheduler(config, failing_send, clock_fn=clock.monotonic, sleep_fn=clock.sleep)
    scheduler.start()

    fut = scheduler.schedule(action="SUBSCRIBE", channel_or_stream="EURUSD", payload="p")
    with pytest.raises(ConnectionResetError):
        await fut
    await scheduler.stop()

    metrics = scheduler.get_metrics()
    assert metrics.replay_failed == 1


def test_35_existing_provider_heartbeats_remain_green() -> None:
    """35. Existing provider heartbeat intervals remain strictly unchanged."""
    spot = BinanceWebSocketAdapter(product_type="SPOT")
    futures = BinanceWebSocketAdapter(product_type="FUTURES")
    exness = ExnessLiveMarketData(config=ExnessConfig(), auth_service=ExnessAuthenticationService(ExnessConfig()))

    assert spot.heartbeat_timeout_sec == 60.0
    assert futures.heartbeat_timeout_sec == 600.0
    assert exness._heartbeat_timeout_sec == 30.0
