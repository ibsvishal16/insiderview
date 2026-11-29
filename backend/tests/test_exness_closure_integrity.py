"""Targeted verification and regression tests for Exness Closure Integrity (ISTS-2.4.4A).

Validates:
1. Strict Forex Volume-Unavailable Semantics:
   - Quote ticks emit volume=None.
   - Initial forming bar, rollover bar, historical bar, and seeded forming bar strictly hold volume=None.
   - volumeAvailable is False, volumeUnit is EXNESS_VOLUME_UNAVAILABLE_UNIT.
   - No synthetic trade counts, volume, or footprint delta generated from quote updates.
   - SQLite persistence and cold reopen via DatabaseManager restore volume=None, volumeAvailable=False,
     and volumeUnit=EXNESS_VOLUME_UNAVAILABLE_UNIT.
2. Stale Feed vs. Quiet Market Classification:
   - Quiet instrument (e.g. illiquid symbol) going stale does not mark transport disconnected or other symbols stale.
   - feedFrozen is False when only a subset of subscribed instruments is stale.
   - feedFrozen is True only when transport is connected and all subscribed instruments are stale.
   - heartbeatHealthy, feedFrozen, and sessionHealthy operate as distinct, honest states.
   - No duplicate transition notifications emitted when freshness does not change.
   - Explicit instrumentSessionStatus is preserved and reported.
3. Disconnect Incident & Candle Persistence:
   - Two consecutive disconnect/reconnect cycles produce distinct, isolated incident boundaries (cycle 2 does not reuse cycle 1 timestamp).
   - Candle spanning confirmed disconnect gap receives DEGRADED_DISCONNECT_GAP.
   - Candle formed after reconnect without disconnect overlap receives NO_KNOWN_LOCAL_LOSS.
   - Disconnect incidents persist to application_metadata and survive cold reopen.
   - Degraded candle persists to SQLite and survives cold reopen with isComplete=True, dataQuality=DEGRADED_DISCONNECT_GAP, volume=None.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import os
import tempfile
from typing import Any
from unittest.mock import AsyncMock

import pytest
from pydantic import SecretStr

from app.db import DatabaseManager
from app.market_data import MarketDataService
from app.market_data.byte_budget import AggregateByteBudgetManager
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.live import (
    ExnessLiveMarketData,
    ExnessQuoteTick,
    ExnessStaleTransitionEvent,
)
from app.market_data.exness.normalizer import (
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessDataNormalizer,
)


class FakeClock:
    """Deterministic monotonic clock provider."""

    def __init__(self, initial_time: float = 1000.0) -> None:
        self.current_time = initial_time

    def __call__(self) -> float:
        return self.current_time

    def advance(self, seconds: float) -> None:
        self.current_time += seconds


class MockWsConnection:
    """Fake WebSocket connection avoiding network I/O."""

    def __init__(self) -> None:
        self.send = AsyncMock()
        self.close = AsyncMock()

    async def __aenter__(self) -> "MockWsConnection":
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        pass

    def __aiter__(self) -> Any:
        return self

    async def __anext__(self) -> str:
        await asyncio.sleep(3600)
        raise StopAsyncIteration


@pytest.fixture(autouse=True)
def mock_websockets(monkeypatch: pytest.MonkeyPatch) -> None:
    """Auto-mock websockets.connect across all tests in this file."""
    mock_conn = MockWsConnection()
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_conn)


def create_test_adapter(
    clock: FakeClock | None = None,
    stale_timeout_sec: float = 30.0,
    ws_url: str | None = "wss://mock.exness.com/ws",
    on_stale_callback: Any = None,
    on_candle_callback: Any = None,
    on_quote_callback: Any = None,
) -> tuple[ExnessLiveMarketData, FakeClock]:
    fake_clock = clock or FakeClock()
    cfg = ExnessConfig(
        account_id="test_acc_123",
        api_key=SecretStr("mock_key"),
        api_secret=SecretStr("mock_secret"),
        ws_url=ws_url,
        stale_quote_timeout_sec=stale_timeout_sec,
    )
    from unittest.mock import MagicMock
    auth = MagicMock(spec=ExnessAuthenticationService)
    auth.get_status.return_value = MagicMock(state="AUTHENTICATED", lastError=None)
    auth.authenticate = AsyncMock(return_value=auth.get_status.return_value)
    auth.build_signed_headers.return_value = {"Authorization": "Signature mock"}
    adapter = ExnessLiveMarketData(
        config=cfg,
        auth_service=auth,
        on_quote_callback=on_quote_callback,
        on_candle_callback=on_candle_callback,
        on_stale_callback=on_stale_callback,
        byte_budget=AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024),
        clock_fn=fake_clock,
    )
    return adapter, fake_clock


# ============================================================================
# GAP 1: STRICT FOREX VOLUME-UNAVAILABLE SEMANTICS
# ============================================================================


@pytest.mark.asyncio
async def test_forex_quote_and_candle_volume_strictly_none():
    """Verify quote ticks and candle lifecycle hold volume=None, volumeAvailable=False, and unavailable unit."""
    emitted_candles: list[dict[str, Any]] = []

    async def on_candle(c: dict[str, Any]):
        emitted_candles.append(c)

    adapter, _ = create_test_adapter(on_candle_callback=on_candle)
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    # 1. First quote in bucket 1700000000000
    q1 = await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})
    assert q1 is not None
    assert q1.volume is None

    # Verify forming bar
    forming = adapter._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]
    assert forming["volume"] is None
    assert forming["volumeAvailable"] is False
    assert forming["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT
    assert forming["tickCount"] == 1

    # 2. Second quote in same bucket
    q2 = await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0855, "ask": 1.0857, "t": 1700000010000})
    assert q2 is not None
    assert q2.volume is None
    assert forming["volume"] is None
    assert forming["tickCount"] == 2

    # 3. Rollover quote into next bucket 1700000060000
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0860, "ask": 1.0862, "t": 1700000060000})

    # The closed rollover bar emitted to on_candle must strictly hold volume=None
    closed_bars = [b for b in emitted_candles if b.get("isComplete")]
    assert len(closed_bars) >= 1
    for bar in closed_bars:
        assert bar["volume"] is None
        assert bar["volumeAvailable"] is False
        assert bar["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT

    # The new forming bar must also hold volume=None
    new_forming = adapter._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]
    assert new_forming["volume"] is None
    assert new_forming["volumeAvailable"] is False
    assert new_forming["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT

    # 4. Seeded forming bar must also hold volume=None
    adapter.seed_forming_bar({
        "instrumentId": "EXNESS:FOREX:GBPUSD",
        "symbol": "GBPUSD",
        "timeframe": "1m",
        "openTimeMs": 1700000060000,
        "open": 1.2500,
        "high": 1.2510,
        "low": 1.2490,
        "close": 1.2505,
        "volume": 0.0,
    })
    seeded = adapter._forming_bars[("EXNESS:FOREX:GBPUSD", "1m")]
    assert seeded["volume"] is None
    assert seeded["volumeAvailable"] is False
    assert seeded["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT

    await adapter.stop()


@pytest.mark.asyncio
async def test_forex_candle_persistence_and_cold_reopen_volume_none():
    """Verify DatabaseManager.get_candles restores volume=None and volumeAvailable=False across cold reopen."""
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
        db_path = os.path.join(tmpdir, "test_exness_closure.db")
        db1 = DatabaseManager(db_path)
        await db1.initialize()

        # Insert Forex candle via MarketDataService callback flow
        service = MarketDataService()
        service._runtime_db = db1

        forex_candle = {
            "instrumentId": "EXNESS:FOREX:EURUSD",
            "symbol": "EURUSD",
            "productType": "FOREX",
            "timeframe": "1m",
            "openTimeMs": 1700000000000,
            "open": 1.0850,
            "high": 1.0860,
            "low": 1.0845,
            "close": 1.0855,
            "volume": None,
            "tickCount": 42,
            "isComplete": True,
            "dataQuality": "NO_KNOWN_LOCAL_LOSS",
            "source": "EXNESS_API_LIVE_QUOTES",
        }
        await service._on_exness_candle(forex_candle)

        # Query via db1 before close
        candles1 = await db1.get_candles("EXNESS:FOREX:EURUSD", "1m")
        assert len(candles1) == 1
        assert candles1[0]["volume"] is None
        assert candles1[0]["volumeAvailable"] is False
        assert candles1[0]["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT
        assert candles1[0]["hasIncompleteVolume"] is True
        assert candles1[0]["isComplete"] is True
        assert candles1[0]["dataQuality"] == "NO_KNOWN_LOCAL_LOSS"

        await db1.close()

        # Cold reopen with fresh DatabaseManager
        db2 = DatabaseManager(db_path)
        await db2.initialize()

        candles2 = await db2.get_candles("EXNESS:FOREX:EURUSD", "1m")
        assert len(candles2) == 1
        assert candles2[0]["volume"] is None
        assert candles2[0]["volumeAvailable"] is False
        assert candles2[0]["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT
        assert candles2[0]["hasIncompleteVolume"] is True
        assert candles2[0]["isComplete"] is True
        assert candles2[0]["dataQuality"] == "NO_KNOWN_LOCAL_LOSS"

        await db2.close()


# ============================================================================
# GAP 2: STALE FEED VS QUIET MARKET CLASSIFICATION
# ============================================================================


@pytest.mark.asyncio
async def test_stale_feed_vs_quiet_market_classification():
    """Verify quiet instrument does not disconnect transport, feedFrozen is separate from quiet symbol, and heartbeat operates independently."""
    clock = FakeClock(1000.0)
    adapter, _ = create_test_adapter(clock=clock, stale_timeout_sec=30.0)

    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")
    await adapter.subscribe(instrument_id="EURTRY", timeframe="1m")

    # Both symbols receive quotes at t=1000.0
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})
    await adapter.process_raw_quote({"s": "EURTRY", "bid": 35.10, "ask": 35.15, "t": 1700000000000})
    adapter.record_heartbeat(timestamp_monotonic=1000.0)

    status0 = adapter.get_status()
    assert status0.state == "CONNECTED"
    assert status0.isStale is False
    assert status0.feedFrozen is False
    assert status0.sessionHealthy is True
    assert status0.heartbeatHealthy is True

    # Advance clock by 35s. EURUSD receives fresh quote at t=1035.0, EURTRY receives nothing (quiet/illiquid)
    clock.advance(35.0)
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0852, "ask": 1.0854, "t": 1700000035000})
    adapter.record_heartbeat(timestamp_monotonic=1035.0)

    status1 = adapter.get_status()
    # Transport remains CONNECTED
    assert status1.state == "CONNECTED"
    # EURUSD is NOT stale
    assert status1.instrumentStaleStatus["EXNESS:FOREX:EURUSD"] is False
    # EURTRY is stale (quiet)
    assert status1.instrumentStaleStatus["EXNESS:FOREX:EURTRY"] is True
    # Feed is NOT frozen because EURUSD is actively flowing!
    assert status1.feedFrozen is False
    # Session is healthy because transport is live and flowing quotes
    assert status1.sessionHealthy is True
    assert status1.heartbeatHealthy is True

    # Now both symbols stop receiving quotes for 35s -> Feed is FROZEN
    clock.advance(35.0)
    status2 = adapter.get_status()
    assert status2.state == "CONNECTED"
    assert status2.feedFrozen is True
    assert status2.sessionHealthy is False  # Frozen feed means session is not fully healthy
    # But heartbeat can still be healthy if socket ping/pong arrived
    adapter.record_heartbeat(timestamp_monotonic=1070.0)
    assert adapter.get_status().heartbeatHealthy is True

    # Explicit broker session status
    adapter.set_instrument_session_status("EXNESS:FOREX:EURTRY", "MARKET_CLOSED")
    status3 = adapter.get_status()
    assert status3.instrumentSessionStatus["EXNESS:FOREX:EURTRY"] == "MARKET_CLOSED"

    await adapter.stop()


@pytest.mark.asyncio
async def test_no_duplicate_stale_transition_notifications():
    """Verify watchdog transition events fire only on state changes, never repeatedly on steady state."""
    clock = FakeClock(1000.0)
    events: list[ExnessStaleTransitionEvent] = []

    async def on_stale(ev: ExnessStaleTransitionEvent):
        events.append(ev)

    adapter, _ = create_test_adapter(clock=clock, stale_timeout_sec=30.0, on_stale_callback=on_stale)
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})

    # Advance beyond timeout
    clock.advance(35.0)
    evs1 = adapter.check_stale_feed()
    assert len(evs1) == 1
    assert evs1[0].is_stale is True

    # Check again at t=40.0 without quotes -> No duplicate transition event!
    clock.advance(5.0)
    evs2 = adapter.check_stale_feed()
    assert len(evs2) == 0

    # Fresh quote arrives -> Transitions back to healthy (1 event)
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0855, "ask": 1.0857, "t": 1700000040000})
    clock.advance(1.0)
    evs3 = adapter.check_stale_feed()
    assert len(evs3) == 0  # Already transitioned in process_raw_quote

    await adapter.stop()


# ============================================================================
# GAP 3: DISCONNECT INCIDENT & CANDLE PERSISTENCE
# ============================================================================


@pytest.mark.asyncio
async def test_multi_cycle_disconnect_boundaries_isolation():
    """Verify two separate disconnect cycles produce distinct incident boundaries without reusing timestamps."""
    adapter, _ = create_test_adapter()
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    # Cycle 1: Disconnect at t=1000s, Reconnect at t=1010s
    inc1 = adapter.record_disconnect(reason="NET_DROP_1", timestamp_iso="2026-11-21T00:10:00+00:00", timestamp_ms=1700000100000)
    assert inc1["start_ms"] == 1700000100000

    archived1 = adapter.record_reconnect(timestamp_iso="2026-11-21T00:10:10+00:00", timestamp_ms=1700000110000)
    assert archived1 is not None
    assert archived1["start_ms"] == 1700000100000
    assert archived1["end_ms"] == 1700000110000
    assert archived1["duration_ms"] == 10000

    # Active disconnect markers must be reset
    assert adapter._current_disconnect_start_ms is None

    # Cycle 2: Second Disconnect at t=1050s, Reconnect at t=1065s
    inc2 = adapter.record_disconnect(reason="NET_DROP_2", timestamp_iso="2026-11-21T00:10:50+00:00", timestamp_ms=1700000150000)
    # MUST NOT reuse Cycle 1's timestamp!
    assert inc2["start_ms"] == 1700000150000
    assert inc2["start_ms"] > archived1["end_ms"]

    archived2 = adapter.record_reconnect(timestamp_iso="2026-11-21T00:11:05+00:00", timestamp_ms=1700000165000)
    assert archived2 is not None
    assert archived2["start_ms"] == 1700000150000
    assert archived2["end_ms"] == 1700000165000
    assert archived2["duration_ms"] == 15000

    # Total recorded incidents must be 2, strictly non-overlapping
    assert len(adapter.disconnect_incidents) == 2
    assert adapter.disconnect_incidents[0]["incident_id"] == "exness_disconnect_1"
    assert adapter.disconnect_incidents[1]["incident_id"] == "exness_disconnect_2"

    await adapter.stop()


@pytest.mark.asyncio
async def test_candle_disconnect_gap_and_healthy_subsequent_candle():
    """Verify candle spanning disconnect is DEGRADED_DISCONNECT_GAP, but subsequent unaffected candle is healthy."""
    emitted_candles: list[dict[str, Any]] = []

    async def on_candle(bar: dict[str, Any]):
        emitted_candles.append(bar)

    adapter, _ = create_test_adapter(on_candle_callback=on_candle)
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    # Aligned 1m bucket: base_ms = 1700000040000 (divisible by 60000)
    # Bucket 1: [1700000040000, 1700000100000)
    base_ms = 1700000040000
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": base_ms + 5000})

    # Disconnect occurs inside Bucket 1 at base_ms + 20000 and reconnects at base_ms + 40000
    adapter.record_disconnect(timestamp_ms=base_ms + 20000)
    adapter.record_reconnect(timestamp_ms=base_ms + 40000)

    # Post-reconnect quote arrives within Bucket 1 at base_ms + 50000
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0855, "ask": 1.0857, "t": base_ms + 50000})

    forming1 = adapter._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]
    assert forming1["dataQuality"] == "DEGRADED_DISCONNECT_GAP"

    # Bucket 2 opens at base_ms + 60000 via rollover quote at base_ms + 65000
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0860, "ask": 1.0862, "t": base_ms + 65000})

    # Bucket 1 was finalized and closed as DEGRADED_DISCONNECT_GAP
    closed_bars = [b for b in emitted_candles if b.get("isComplete")]
    assert len(closed_bars) >= 1
    assert closed_bars[-1]["dataQuality"] == "DEGRADED_DISCONNECT_GAP"

    # Bucket 2 was NOT affected by any disconnect -> MUST BE NO_KNOWN_LOCAL_LOSS!
    forming2 = adapter._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]
    assert forming2["dataQuality"] == "NO_KNOWN_LOCAL_LOSS"

    await adapter.stop()


@pytest.mark.asyncio
async def test_disconnect_incidents_persisted_to_metadata_survive_reopen():
    """Verify disconnect incidents persisted to SQLite application_metadata survive DatabaseManager cold reopen."""
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
        db_path = os.path.join(tmpdir, "test_metadata_reopen.db")
        db1 = DatabaseManager(db_path)
        await db1.initialize()

        service = MarketDataService()
        service._runtime_db = db1

        # Simulate Exness live adapter with two disconnect incidents
        adapter, _ = create_test_adapter()
        service.exness_provider.live_market_data = adapter

        adapter.record_disconnect(reason="NET_OUTAGE_A", timestamp_iso="2026-11-21T01:00:00+00:00", timestamp_ms=1700001000000)
        adapter.record_reconnect(timestamp_iso="2026-11-21T01:00:20+00:00", timestamp_ms=1700001020000)

        adapter.record_disconnect(reason="NET_OUTAGE_B", timestamp_iso="2026-11-21T01:02:00+00:00", timestamp_ms=1700001120000)
        adapter.record_reconnect(timestamp_iso="2026-11-21T01:02:15+00:00", timestamp_ms=1700001135000)

        # Trigger state change flush
        await service._on_exness_state_change("CONNECTED", None)

        # Verify incidents stored in db1
        incidents1 = await db1.get_stream_incidents("EXNESS")
        assert len(incidents1) == 2
        assert incidents1[0]["start_ms"] == 1700001000000
        assert incidents1[1]["start_ms"] == 1700001120000

        await db1.close()

        # Cold reopen with db2
        db2 = DatabaseManager(db_path)
        await db2.initialize()

        incidents2 = await db2.get_stream_incidents("EXNESS")
        assert len(incidents2) == 2
        assert incidents2[0]["start_ms"] == 1700001000000
        assert incidents2[0]["reason"] == "NET_OUTAGE_A"
        assert incidents2[1]["start_ms"] == 1700001120000
        assert incidents2[1]["reason"] == "NET_OUTAGE_B"

        await db2.close()
        await adapter.stop()


@pytest.mark.asyncio
async def test_degraded_disconnect_gap_candle_persistence_cold_reopen():
    """Verify DEGRADED_DISCONNECT_GAP candle survives SQLite persistence and cold reopen."""
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
        db_path = os.path.join(tmpdir, "test_degraded_reopen.db")
        db1 = DatabaseManager(db_path)
        await db1.initialize()

        service = MarketDataService()
        service._runtime_db = db1

        # Completed degraded candle spanning a disconnect gap
        degraded_candle = {
            "instrumentId": "EXNESS:FOREX:EURUSD",
            "symbol": "EURUSD",
            "productType": "FOREX",
            "timeframe": "1m",
            "openTimeMs": 1700000000000,
            "open": 1.0850,
            "high": 1.0865,
            "low": 1.0840,
            "close": 1.0860,
            "volume": None,
            "tickCount": 15,
            "isComplete": True,
            "dataQuality": "DEGRADED_DISCONNECT_GAP",
            "source": "EXNESS_API_LIVE_QUOTES",
        }
        await service._on_exness_candle(degraded_candle)

        # Cold reopen
        await db1.close()

        db2 = DatabaseManager(db_path)
        await db2.initialize()

        restored = await db2.get_candles("EXNESS:FOREX:EURUSD", "1m")
        assert len(restored) == 1
        candle = restored[0]
        assert candle["dataQuality"] == "DEGRADED_DISCONNECT_GAP"
        assert candle["isComplete"] is True
        assert candle["volume"] is None
        assert candle["volumeAvailable"] is False
        assert candle["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT
        assert candle["hasIncompleteVolume"] is True
        assert candle["has_missing_data"] is True

        await db2.close()
