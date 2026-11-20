"""Phase 3.2 Final Acceptance Audit: Historical-to-Live overlap, duplication & loss tests.

Deterministic (no network). Verifies that no trade is double-counted or silently lost across:
1. REST forming candle that already contains earlier (pre-subscription) trades.
2. Buffered live trades overlapping the REST candle snapshot.
3. Trades arriving after the REST snapshot.
4. Duplicate replay after reconnect (REST reconciliation + re-delivered frames).
5. Service-level watermark timing (watermark taken AFTER the REST response is received).
6. Non-authoritative snapshot, missing forming bucket, and transition buffer overflow -> partial (never silent).
7. REST adapter never labels the currently forming bucket as a complete candle.
"""

from __future__ import annotations

import time
from typing import Any

import pytest

from app.db import CandleInput
from app.market_data import (
    BoundedMarketCache,
    LiveTradeProcessor,
    MarketDataService,
    RealTimeCandleEngine,
    compute_utc_bucket_start_ms,
)
from app.market_data.coindcx_ws import (
    COINDCX_FUTURES_SOCKETIO_WS_URL,
    COINDCX_SPOT_SOCKETIO_WS_URL,
    CoinDCXFuturesWebSocketAdapter,
    CoinDCXSpotWebSocketAdapter,
)

INST = "COINDCX:SPOT:BTCUSDT"
B0 = 1794318000000  # 1m bucket start (UTC minute boundary)


def _trade(processor: LiveTradeProcessor, ts: int, price: float, qty: float, inst: str = INST) -> Any:
    t = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id=inst,
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"data": {"T": ts, "p": str(price), "q": str(qty), "m": 0, "s": "B-BTC_USDT", "pr": "spot"}},
        receive_timestamp_ms=ts + 5,
    )
    assert t is not None
    return t


def _rest_candle(open_ms: int, o: float, h: float, l: float, c: float, v: float, complete: bool = False) -> dict[str, Any]:
    return {
        "instrumentId": INST,
        "symbol": "BTCUSDT",
        "timeframe": "1m",
        "openTimeMs": open_ms,
        "open": o,
        "high": h,
        "low": l,
        "close": c,
        "volume": v,
        "isComplete": complete,
        "source": "COINDCX_SPOT_HISTORICAL",
    }


def _engine_in_transition() -> RealTimeCandleEngine:
    engine = RealTimeCandleEngine()
    engine.begin_historical_transition(
        instrument_id=INST, symbol="BTCUSDT", product_type="SPOT", base_currency="BTC", timeframe="1m"
    )
    return engine


def _complete(engine: RealTimeCandleEngine, candles: list[dict[str, Any]], watermark: int, **kw: Any) -> list[Any]:
    return engine.complete_historical_transition(
        instrument_id=INST,
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
        historical_candles=candles,
        snapshot_watermark_ms=watermark,
        now_ms=watermark,
        **kw,
    )


def _bar(engine: RealTimeCandleEngine, open_ms: int) -> dict[str, Any]:
    return {c["openTimeMs"]: c for c in engine.get_series_candles(INST, "1m")}[open_ms]


# ---------------------------------------------------------------------------------------------
def test_rest_forming_candle_with_earlier_trades_is_not_recounted() -> None:
    """(1) REST forming candle already contains pre-subscription trades (vol 5.0). Live adds only new ones."""
    processor = LiveTradeProcessor()
    engine = _engine_in_transition()
    watermark = B0 + 20_000
    # No buffered trades; REST already holds trades from B0..B0+20s (volume 5.0)
    replayed = _complete(
        engine, [_rest_candle(B0, 100.0, 105.0, 99.0, 104.0, 5.0)], watermark, live_capture_start_ms=B0 + 15_000
    )
    assert replayed == []
    bar = _bar(engine, B0)
    assert bar["volume"] == pytest.approx(5.0)
    assert bar["isComplete"] is False
    assert bar["liveTransitionWatermarkMs"] == watermark

    engine.apply_trade(_trade(processor, B0 + 25_000, 106.0, 0.4))
    engine.apply_trade(_trade(processor, B0 + 30_000, 103.0, 0.6))
    bar = _bar(engine, B0)
    assert bar["volume"] == pytest.approx(6.0)  # 5.0 + 0.4 + 0.6
    assert bar["open"] == pytest.approx(100.0)  # REST open preserved
    assert bar["high"] == pytest.approx(106.0)
    assert bar["close"] == pytest.approx(103.0)
    assert engine.get_series_diagnostics(INST, "1m")["partialBuckets"] == []


def test_buffered_trades_overlapping_rest_snapshot_counted_exactly_once() -> None:
    """(2) Trades buffered during REST load: T <= watermark are inside REST volume; T > watermark are new."""
    processor = LiveTradeProcessor()
    engine = _engine_in_transition()
    capture_start = B0 + 10_000
    watermark = B0 + 20_000
    overlap_a = _trade(processor, B0 + 12_000, 104.5, 1.0)  # included in REST
    overlap_b = _trade(processor, B0 + 20_000, 104.0, 0.5)  # T == watermark -> included in REST
    post_c = _trade(processor, B0 + 20_001, 107.0, 0.25)  # executed after REST served -> new
    for t in (overlap_a, overlap_b, post_c):
        assert engine.apply_trade(t) == []  # buffered during transition

    # REST volume 5.0 already includes overlap_a (1.0) + overlap_b (0.5)
    replayed = _complete(
        engine, [_rest_candle(B0, 100.0, 105.0, 99.0, 104.0, 5.0)], watermark, live_capture_start_ms=capture_start
    )
    assert len(replayed) == 3
    bar = _bar(engine, B0)
    assert bar["volume"] == pytest.approx(5.25)  # 5.0 + post_c only (NOT 6.75)
    assert bar["high"] == pytest.approx(107.0)
    assert bar["close"] == pytest.approx(107.0)
    diag = engine.get_series_diagnostics(INST, "1m")
    assert diag["coveredTradesSkippedCount"] == 2
    assert diag["transitionDroppedCount"] == 0
    assert diag["partialBuckets"] == []


def test_trades_after_snapshot_counted_once_and_duplicate_frames_rejected() -> None:
    """(3) Trades after the snapshot are counted exactly once, including across a bucket rollover."""
    processor = LiveTradeProcessor()
    engine = _engine_in_transition()
    watermark = B0 + 30_000
    _complete(engine, [_rest_candle(B0, 100.0, 101.0, 99.0, 100.5, 2.0)], watermark)

    t1 = _trade(processor, B0 + 40_000, 101.5, 0.3)
    engine.apply_trade(t1)
    # Same trade object re-applied (e.g. internal replay) -> engine bucket dedup rejects it
    assert engine.apply_trade(t1) == []
    # Same wire frame re-delivered -> trade processor dedup rejects it
    dup = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id=INST,
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"data": {"T": B0 + 40_000, "p": "101.5", "q": "0.3", "m": 0, "s": "B-BTC_USDT", "pr": "spot"}},
    )
    assert dup is None
    assert _bar(engine, B0)["volume"] == pytest.approx(2.3)

    # Rollover into the next bucket finalizes B0 as complete (authoritative REST + full live coverage)
    res = engine.apply_trade(_trade(processor, B0 + 61_000, 102.0, 0.7))
    assert res[0].was_rollover is True
    assert res[0].completed_candle is not None
    assert res[0].completed_candle["isComplete"] is True
    assert res[0].completed_candle["volume"] == pytest.approx(2.3)
    assert res[0].updated_candle["volume"] == pytest.approx(0.7)


def test_duplicate_replay_after_reconnect_not_double_counted() -> None:
    """(4) Live A,B counted -> disconnect (C missed) -> REST reconcile -> A,B re-delivered -> D new."""
    processor = LiveTradeProcessor()
    engine = _engine_in_transition()
    _complete(engine, [_rest_candle(B0, 100.0, 100.0, 100.0, 100.0, 1.0)], B0 + 5_000)

    a = _trade(processor, B0 + 10_000, 101.0, 0.5)
    b = _trade(processor, B0 + 15_000, 102.0, 0.5)
    engine.apply_trade(a)
    engine.apply_trade(b)
    assert _bar(engine, B0)["volume"] == pytest.approx(2.0)

    # Outage: trade C (T=B0+20s, qty 0.8) missed by WS. REST after reconnect includes 1.0 + A + B + C = 2.8
    reconnect_snapshot_ms = B0 + 25_000
    reconciled = engine.reconcile_rest_snapshot_on_reconnect(
        instrument_id=INST,
        timeframe="1m",
        rest_candles=[
            _rest_candle(B0 - 60_000, 99.0, 99.5, 98.5, 99.0, 9.0, complete=True),  # older bucket: ignored
            _rest_candle(B0, 100.0, 102.5, 100.0, 102.2, 2.8),
        ],
        snapshot_watermark_ms=reconnect_snapshot_ms,
    )
    assert [c["openTimeMs"] for c in reconciled] == [B0]
    assert _bar(engine, B0)["volume"] == pytest.approx(2.8)  # gap recovered, not 2.0 + 2.8

    # Server re-delivers A and B after resubscription (same objects bypassing processor, worst case)
    assert engine.apply_trade(a) == []
    assert engine.apply_trade(b) == []
    # Re-delivered C (never seen live, but already inside REST volume, T <= watermark) -> no volume added
    c = _trade(processor, B0 + 20_000, 102.2, 0.8)
    engine.apply_trade(c)
    assert _bar(engine, B0)["volume"] == pytest.approx(2.8)
    # Brand-new trade D after the reconnect snapshot -> counted once
    engine.apply_trade(_trade(processor, B0 + 26_000, 102.4, 0.2))
    bar = _bar(engine, B0)
    assert bar["volume"] == pytest.approx(3.0)
    assert bar["close"] == pytest.approx(102.4)
    assert bar["isComplete"] is False


def test_reconnect_across_bucket_rollover_finalizes_previous_bucket_from_rest() -> None:
    """(4b) Outage spans a bucket boundary: previous forming bucket is finalized from REST, new one forms."""
    processor = LiveTradeProcessor()
    engine = _engine_in_transition()
    _complete(engine, [_rest_candle(B0, 100.0, 100.0, 100.0, 100.0, 1.0)], B0 + 5_000)
    engine.apply_trade(_trade(processor, B0 + 10_000, 101.0, 0.5))

    reconciled = engine.reconcile_rest_snapshot_on_reconnect(
        instrument_id=INST,
        timeframe="1m",
        rest_candles=[
            _rest_candle(B0, 100.0, 103.0, 99.5, 102.0, 4.0, complete=True),
            _rest_candle(B0 + 60_000, 102.0, 102.5, 101.5, 102.1, 0.9),
        ],
        snapshot_watermark_ms=B0 + 70_000,
    )
    assert [c["openTimeMs"] for c in reconciled] == [B0, B0 + 60_000]
    prev = _bar(engine, B0)
    assert prev["isComplete"] is True and prev["volume"] == pytest.approx(4.0)
    cur = _bar(engine, B0 + 60_000)
    assert cur["isComplete"] is False and cur["volume"] == pytest.approx(0.9)
    engine.apply_trade(_trade(processor, B0 + 65_000, 102.1, 0.3))  # inside REST snapshot -> skipped
    engine.apply_trade(_trade(processor, B0 + 71_000, 102.3, 0.4))  # after snapshot -> counted
    assert _bar(engine, B0 + 60_000)["volume"] == pytest.approx(1.3)


def test_non_authoritative_snapshot_missing_bucket_and_overflow_are_flagged_partial() -> None:
    """(6) Possible loss is never silent: partial flags for SQLite fallback, missing bucket, overflow."""
    processor = LiveTradeProcessor()

    # 6a. REST refresh failed -> forming bar from SQLite persisted at B0+8s -> partial, watermark = persist time
    engine = _engine_in_transition()
    engine.apply_trade(_trade(processor, B0 + 12_000, 101.0, 0.5))  # buffered, after persist time
    cached = _rest_candle(B0, 100.0, 100.5, 99.5, 100.2, 1.0)
    cached["ingestedAt"] = "2026-11-10T13:40:08+00:00"  # == B0 + 8s
    _complete(engine, [cached], B0 + 20_000, forming_snapshot_authoritative=False)
    bar = _bar(engine, B0)
    assert bar["volume"] == pytest.approx(1.5)  # buffered trade NOT discarded
    assert B0 in engine.get_series_diagnostics(INST, "1m")["partialBuckets"]

    # 6b. Snapshot lacks the bucket in which live capture began -> partial
    p2 = LiveTradeProcessor()
    engine2 = _engine_in_transition()
    engine2.apply_trade(_trade(p2, B0 + 30_000, 101.0, 0.5))
    _complete(engine2, [], B0 + 35_000, live_capture_start_ms=B0 + 25_000)
    assert _bar(engine2, B0)["volume"] == pytest.approx(0.5)
    assert B0 in engine2.get_series_diagnostics(INST, "1m")["partialBuckets"]
    res = engine2.apply_trade(_trade(p2, B0 + 61_000, 101.5, 0.1))
    assert res[0].completed_candle is not None
    assert res[0].completed_candle["isComplete"] is False  # stays partial after rollover

    # 6c. Transition buffer overflow -> dropped trades counted and their bucket flagged partial
    p3 = LiveTradeProcessor()
    engine3 = RealTimeCandleEngine(max_transition_buffer_size=64)
    engine3.begin_historical_transition(
        instrument_id=INST, symbol="BTCUSDT", product_type="SPOT", base_currency="BTC", timeframe="1m"
    )
    for i in range(70):
        engine3.apply_trade(_trade(p3, B0 + 21_000 + i * 10, 100.0 + i * 0.01, 0.01))
    _complete(engine3, [_rest_candle(B0, 100.0, 100.0, 100.0, 100.0, 1.0)], B0 + 20_000)
    diag = engine3.get_series_diagnostics(INST, "1m")
    assert diag["transitionDroppedCount"] == 6
    assert B0 in diag["partialBuckets"]
    assert _bar(engine3, B0)["volume"] == pytest.approx(1.0 + 64 * 0.01)


class _StubAdapter:
    def __init__(self, product: str) -> None:
        self.product = product
        self.subscribed: list[str] = []

    async def subscribe(self, *, instrument_id: str, symbol: str, provider_pair: str) -> None:
        self.subscribed.append(instrument_id)

    async def unsubscribe(self, instrument_id: str) -> bool:
        return True

    async def stop(self) -> None:
        return None

    def format_trade_channel(self, provider_pair: str) -> str:
        return f"{provider_pair}@trades"

    def get_status(self) -> Any:
        class _S:
            state = "CONNECTED"

            def model_dump(self_inner) -> dict[str, Any]:
                return {"state": "CONNECTED"}

        return _S()


class _FakeDb:
    async def get_instrument_by_id_or_symbol(self, _identifier: str) -> dict[str, Any]:
        return {
            "id": INST,
            "symbol": "BTCUSDT",
            "dataProvider": "COINDCX",
            "productType": "SPOT",
            "providerPair": "B-BTC_USDT",
            "baseCurrency": "BTC",
        }

    async def insert_candle(self, *_a: Any, **_k: Any) -> None:
        return None


@pytest.mark.asyncio
async def test_service_watermark_taken_after_rest_response_prevents_double_count() -> None:
    """(5) A trade executed DURING the REST request (and included in REST volume) must not be re-added.

    Regression for the audited defect: the old watermark was taken BEFORE the REST call.
    """
    processor = LiveTradeProcessor()
    service = MarketDataService(spot_ws=_StubAdapter("SPOT"), futures_ws=_StubAdapter("FUTURES"))  # type: ignore[arg-type]
    db = _FakeDb()
    cache = BoundedMarketCache()
    tf = "1D"
    calls: dict[str, Any] = {}

    async def fake_backfill(**kwargs: Any) -> dict[str, Any]:
        calls.update(kwargs)
        now_ms = int(time.time() * 1000)
        day_open = compute_utc_bucket_start_ms(now_ms, tf)
        # Trade executed while the REST request is in flight; exchange includes it in REST volume.
        in_flight = _trade(processor, now_ms + 1, 70_000.0, 0.75)
        service.candle_engine.apply_trade(in_flight)  # arrives via WS -> buffered
        time.sleep(0.005)
        return {
            "candles": [
                {
                    "instrumentId": INST,
                    "symbol": "BTCUSDT",
                    "timeframe": tf,
                    "openTimeMs": day_open,
                    "open": 69_000.0,
                    "high": 70_100.0,
                    "low": 68_900.0,
                    "close": 70_000.0,
                    "volume": 12.75,  # includes the in-flight 0.75
                    "isComplete": False,
                    "source": "COINDCX_SPOT_HISTORICAL",
                }
            ]
        }

    service.get_or_backfill_candles = fake_backfill  # type: ignore[method-assign]
    resp = await service.subscribe_live_series(db=db, cache=cache, identifier=INST, timeframe=tf)  # type: ignore[arg-type]
    assert resp["status"] == "SUBSCRIBED"
    assert calls["force_refresh"] is True  # fresh REST snapshot, never a stale cached forming bar
    bars = service.candle_engine.get_series_candles(INST, tf)
    assert len(bars) == 1
    assert bars[0]["volume"] == pytest.approx(12.75)  # NOT 13.5
    assert service.candle_engine.get_series_diagnostics(INST, tf)["coveredTradesSkippedCount"] == 1

    # A trade after the snapshot is counted once
    later = _trade(processor, int(time.time() * 1000) + 50, 70_050.0, 0.25)
    service.candle_engine.apply_trade(later)
    assert service.candle_engine.get_series_candles(INST, tf)[0]["volume"] == pytest.approx(13.0)


@pytest.mark.asyncio
async def test_rest_retrieval_marks_forming_bucket_incomplete() -> None:
    """(7) CoinDCX REST returns the forming bucket; it must never be stored as a complete candle."""
    service = MarketDataService(spot_ws=_StubAdapter("SPOT"), futures_ws=_StubAdapter("FUTURES"))  # type: ignore[arg-type]
    coord = service.candle_coordinator
    now_ms = int(time.time() * 1000)
    cur = compute_utc_bucket_start_ms(now_ms, "1m")

    async def fake_fetch(**_kwargs: Any) -> Any:
        rows = [
            CandleInput(
                symbol=INST, timeframe="1m", open_time_ms=cur - 60_000 * k,
                open=1.0, high=1.0, low=1.0, close=1.0, volume=1.0,
                is_complete=True, source="COINDCX_SPOT_HISTORICAL",
            )
            for k in (2, 1, 0)
        ]
        return rows, []

    coord.spot_adapter.fetch_paginated_range = fake_fetch  # type: ignore[method-assign]
    candles, _gaps, coverage = await coord.retrieve_candles(
        instrument_id=INST, symbol="BTCUSDT", provider_pair="B-BTC_USDT",
        product_type="SPOT", timeframe="1m", limit=3, base_currency="BTC",
    )
    by_open = {c.open_time_ms: c for c in candles}
    assert by_open[cur].is_complete is False
    assert by_open[cur - 60_000].is_complete is True
    assert by_open[cur - 120_000].is_complete is True
    assert coverage.incompleteBucketsCount == 1


def test_official_endpoints_per_product() -> None:
    """Spot uses wss://stream-spot.coindcx.com, Futures uses wss://stream.coindcx.com (official docs)."""
    p = LiveTradeProcessor()
    spot = CoinDCXSpotWebSocketAdapter(trade_processor=p)
    fut = CoinDCXFuturesWebSocketAdapter(trade_processor=p)
    assert spot.ws_url == COINDCX_SPOT_SOCKETIO_WS_URL
    assert spot.ws_url.startswith("wss://stream-spot.coindcx.com/socket.io/?EIO=3")
    assert fut.ws_url == COINDCX_FUTURES_SOCKETIO_WS_URL
    assert fut.ws_url.startswith("wss://stream.coindcx.com/socket.io/?EIO=3")
    assert spot.get_status().endpoint == COINDCX_SPOT_SOCKETIO_WS_URL
    assert fut.get_status().endpoint == COINDCX_FUTURES_SOCKETIO_WS_URL
