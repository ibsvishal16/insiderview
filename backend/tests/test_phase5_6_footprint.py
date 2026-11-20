"""Phase 5.1 + Phase 6.1 Automated Pytest Suite: Footprint Engine Foundation.

Covers all mandatory test areas:
1. Bid/Ask classification (`m=0` Ask taker, `m=1` Bid taker) & conservation of volume.
2. Exact delta calculation (`Delta = Ask - Bid`).
3. Decimal tick-size price level mapping (zero float drift).
4. Trade deduplication (explicit ID & deterministic fingerprint) + duplicate WS frame rejection.
5. Out-of-order trades updating prior buckets without corrupting ordering.
6. UTC candle timeframe boundaries (`1m`, `5m`, `1h`) & bucket rollover finalization.
7. Strict CoinDCX Spot vs Futures isolation & rejection of non-executed-trade Forex quotes.
8. Schema v3 -> v4 non-destructive SQLite WAL migration, composite uniqueness & batched writes.
9. 10-day rolling retention pruning (per-instrument & startup/background pruning).
10. Missing/ambiguous aggressor-side (`m=None`) mapped honestly to `unclassified_volume`.
11. No synthetic historical footprint generated from OHLCV candles.
12. Backend API endpoints (`/api/v1/footprint`, `/latest`, `/availability`), reconnect gap marking,
    and existing CoinDCX candle engine regression check.
13. Real live CoinDCX Spot & Futures WebSocket Footprint capture integration test.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
import sqlite3

import httpx
import pytest

from app.config import BackendSettings
from app.db import (
    FOOTPRINT_RETENTION_DAYS,
    SCHEMA_VERSION,
    CandleInput,
    DatabaseManager,
    FootprintCandleStatusInput,
    FootprintClusterInput,
)
from app.market_data import (
    FootprintAggregatorEngine,
    LiveTradeProcessor,
    MarketDataService,
    NormalizedTradeEvent,
    classify_aggressor_side,
    map_price_to_tick_level,
    parse_coindcx_recent_trades,
)
from app.server import create_app


@pytest.fixture
def temp_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54329,
        session_token="phase56-footprint-secret-token-0123456789",
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )


def _make_trade(
    *,
    instrument_id: str = "COINDCX:SPOT:BTCUSDT",
    symbol: str = "BTCUSDT",
    product_type: str = "SPOT",
    trade_id: str,
    price: float,
    quantity: float,
    timestamp_ms: int,
    is_buyer_maker: bool | None,
    provider: str = "COINDCX",
) -> NormalizedTradeEvent:
    return NormalizedTradeEvent(
        instrument_id=instrument_id,
        symbol=symbol,
        provider=provider,
        product_type=product_type,  # type: ignore[arg-type]
        provider_pair="B-BTC_USDT",
        trade_id=trade_id,
        has_explicit_trade_id=True,
        price=price,
        quantity=quantity,
        timestamp_ms=timestamp_ms,
        receive_timestamp_ms=timestamp_ms + 5,
        is_buyer_maker=is_buyer_maker,
        arrival_seq=1,
    )


def test_tick_mapping_aggressor_classification_and_delta_math() -> None:
    """Verify exact Decimal tick rounding, Bid/Ask classification, Delta = Ask - Bid, and missing `m`."""
    assert map_price_to_tick_level(73693.57, 0.1) == 73693.5
    assert map_price_to_tick_level(73693.50000000001, 0.1) == 73693.5
    assert map_price_to_tick_level(1.23459, 0.0001) == 1.2345
    assert classify_aggressor_side(False) == "ASK"
    assert classify_aggressor_side(True) == "BID"
    assert classify_aggressor_side(None) == "UNCLASSIFIED"

    engine = FootprintAggregatorEngine()
    base_ms = 1_794_400_200_000  # Exact multiple of 60_000 (1m boundary)
    engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=0.1,
        capture_started_ms=base_ms,
    )

    # T1: m=False -> ASK (+2.5 BTC) at 73693.5
    engine.apply_trade(
        _make_trade(trade_id="t1", price=73693.54, quantity=2.5, timestamp_ms=base_ms + 100, is_buyer_maker=False)
    )
    # T2: m=True -> BID (+1.0 BTC) at same tick 73693.5
    engine.apply_trade(
        _make_trade(trade_id="t2", price=73693.59, quantity=1.0, timestamp_ms=base_ms + 200, is_buyer_maker=True)
    )
    # T3: Duplicate trade_id rejected
    assert (
        engine.apply_trade(
            _make_trade(trade_id="t2", price=73693.59, quantity=1.0, timestamp_ms=base_ms + 200, is_buyer_maker=True)
        )
        == []
    )
    # T4: Missing `m` -> UNCLASSIFIED (+0.5 BTC), NEVER invented as Bid or Ask
    engine.apply_trade(
        _make_trade(trade_id="t3", price=73693.51, quantity=0.5, timestamp_ms=base_ms + 300, is_buyer_maker=None)
    )

    latest = engine.get_latest_candle(instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m")
    assert latest is not None
    assert len(latest["levels"]) == 1
    lv = latest["levels"][0]
    assert lv["priceLevel"] == 73693.5
    assert lv["askVolume"] == pytest.approx(2.5)
    assert lv["bidVolume"] == pytest.approx(1.0)
    assert lv["unclassifiedVolume"] == pytest.approx(0.5)
    assert lv["delta"] == pytest.approx(1.5)  # 2.5 - 1.0
    assert lv["totalVolume"] == pytest.approx(4.0)
    assert lv["tradeCount"] == 3
    assert lv["unclassifiedTradeCount"] == 1
    assert latest["aggressorClassification"] == "PARTIAL_UNCLASSIFIED"
    assert latest["candleDelta"] == pytest.approx(1.5)


def test_out_of_order_trades_timeframe_rollover_and_spot_futures_isolation() -> None:
    """Verify multi-timeframe boundaries, rollovers, out-of-order updates, and Spot/Futures separation."""
    engine = FootprintAggregatorEngine()
    t0 = 1_794_400_200_000  # 1m and 5m open: 1794400200000 % 300000 == 0
    for inst, ptype in (("COINDCX:SPOT:BTCUSDT", "SPOT"), ("COINDCX:FUTURES:BTCUSDT", "FUTURES")):
        for tf in ("1m", "5m"):
            engine.register_series(
                instrument_id=inst,
                symbol="BTCUSDT",
                product_type=ptype,  # type: ignore[arg-type]
                timeframe=tf,
                tick_size=0.1,
                capture_started_ms=t0,
            )

    # Spot trade in bucket 0
    engine.apply_trade(
        _make_trade(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            product_type="SPOT",
            trade_id="s1",
            price=74000.12,
            quantity=1.2,
            timestamp_ms=t0 + 5_000,
            is_buyer_maker=False,
        )
    )
    # Futures trade in bucket 0 (same symbol, different product & price)
    engine.apply_trade(
        _make_trade(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            product_type="FUTURES",
            trade_id="f1",
            price=74025.33,
            quantity=3.4,
            timestamp_ms=t0 + 6_000,
            is_buyer_maker=True,
        )
    )
    # Spot trade rolling over into bucket 1 (t0 + 60s -> completes Spot 1m bucket 0, keeps 5m forming!)
    res_roll = engine.apply_trade(
        _make_trade(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            product_type="SPOT",
            trade_id="s2",
            price=74001.0,
            quantity=0.8,
            timestamp_ms=t0 + 61_000,
            is_buyer_maker=False,
        )
    )
    assert len(res_roll) == 2
    by_tf = {r.timeframe: r for r in res_roll}
    assert by_tf["1m"].was_rollover is True
    assert by_tf["5m"].was_rollover is False

    # Out-of-order late trade belonging to bucket 0
    res_late = engine.apply_trade(
        _make_trade(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            product_type="SPOT",
            trade_id="s_late",
            price=74000.18,
            quantity=0.3,
            timestamp_ms=t0 + 55_000,
            is_buyer_maker=True,
        )
    )
    assert {r.timeframe: r.was_out_of_order for r in res_late}["1m"] is True

    spot_1m = engine.get_candles(instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m")
    fut_1m = engine.get_candles(instrument_id="COINDCX:FUTURES:BTCUSDT", timeframe="1m")
    assert [c["candleOpenMs"] for c in spot_1m] == [t0, t0 + 60_000]
    assert spot_1m[0]["isComplete"] is True
    assert spot_1m[0]["completenessStatus"] == "COMPLETE_LIVE"
    assert spot_1m[0]["totalAskVolume"] == pytest.approx(1.2)
    assert spot_1m[0]["totalBidVolume"] == pytest.approx(0.3)
    assert len(fut_1m) == 1
    assert fut_1m[0]["totalBidVolume"] == pytest.approx(3.4)
    assert fut_1m[0]["levels"][0]["priceLevel"] == 74025.3


@pytest.mark.asyncio
async def test_duplicate_ws_events_and_no_candle_regression() -> None:
    """Duplicate Socket.IO `new-trade` frames must be dropped identically by both candle & footprint engines."""
    svc = MarketDataService()
    svc.footprint_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=0.01,
        capture_started_ms=1_794_400_200_000,
    )
    svc.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )

    raw_payload = {
        "event": "new-trade",
        "data": '{"T":1794400205000,"p":"73723.00","q":"0.25","m":0,"s":"B-BTC_USDT","pr":"spot"}',
    }
    first = svc.trade_processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload=raw_payload,
    )
    dup = svc.trade_processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload=raw_payload,
    )
    assert first is not None
    assert dup is None

    await svc._on_live_trade(first)
    # Also replay normalized event directly to verify engine-level idempotency
    await svc._on_live_trade(first)

    fp = svc.footprint_engine.get_latest_candle(
        instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m"
    )
    candles = svc.candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert fp is not None
    assert fp["tradeCount"] == 1
    assert fp["totalAskVolume"] == pytest.approx(0.25)
    assert len(candles) == 1
    assert candles[-1]["volume"] == pytest.approx(0.25)


@pytest.mark.asyncio
async def test_sqlite_v3_to_v4_migration_and_10_day_retention(
    temp_settings: BackendSettings,
) -> None:
    """Verify non-destructive v3->v4 migration, composite uniqueness, and 10-day retention pruning."""
    temp_settings.ensure_directories()
    db_path = temp_settings.db_path

    # Seed an authentic v3 database containing an instrument and candle BEFORE upgrading to v4
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE application_metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO application_metadata VALUES ('schema_version', '3', '2026-11-01T00:00:00Z');
        CREATE TABLE instruments (
            id TEXT PRIMARY KEY NOT NULL, symbol TEXT NOT NULL, display_name TEXT NOT NULL,
            asset_category TEXT NOT NULL, base_currency TEXT NOT NULL, quote_currency TEXT NOT NULL,
            data_provider TEXT NOT NULL, product_type TEXT NOT NULL DEFAULT 'SPOT',
            provider_symbol TEXT NOT NULL DEFAULT '', provider_pair TEXT NOT NULL DEFAULT '',
            margin_currency TEXT, pip_size REAL NOT NULL, price_precision INTEGER NOT NULL,
            quantity_precision INTEGER NOT NULL DEFAULT 4, is_active INTEGER NOT NULL DEFAULT 1,
            feed_status TEXT NOT NULL DEFAULT 'OFFLINE_CATALOG', last_discovered_at TEXT,
            provider_metadata_json TEXT, created_at TEXT NOT NULL,
            UNIQUE (data_provider, product_type, symbol)
        );
        INSERT INTO instruments VALUES (
            'COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'Bitcoin / Tether (Spot)', 'CRYPTO', 'BTC', 'USDT',
            'COINDCX', 'SPOT', 'BTCUSDT', 'B-BTC_USDT', NULL, 0.01, 2, 5, 1, 'DISCOVERED_SPOT',
            '2026-11-01T00:00:00Z', '{}', '2026-11-01T00:00:00Z'
        );
        CREATE TABLE candles (
            id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id TEXT NOT NULL, symbol TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'COINDCX', product_type TEXT NOT NULL DEFAULT 'SPOT',
            timeframe TEXT NOT NULL, open_time_ms INTEGER NOT NULL, open REAL NOT NULL,
            high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
            is_complete INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL, ingested_at TEXT NOT NULL,
            UNIQUE (instrument_id, timeframe, open_time_ms)
        );
        INSERT INTO candles (instrument_id, symbol, provider, product_type, timeframe, open_time_ms,
            open, high, low, close, volume, is_complete, source, ingested_at)
        VALUES ('COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'COINDCX', 'SPOT', '1m', 1794000000000,
            73000, 73100, 72950, 73050, 12.5, 1, 'COINDCX_SPOT_REST', '2026-11-01T00:01:00Z');
        """
    )
    conn.commit()
    conn.close()

    db = DatabaseManager(db_path)
    await db.initialize()
    try:
        assert await db.get_schema_version() == SCHEMA_VERSION == "6"
        assert await db.get_journal_mode() == "wal"
        tables = await db.get_tables()
        assert "footprint_clusters" in tables
        assert "footprint_candle_status" in tables
        # Historical candles were NOT deleted and NO synthetic footprint was created from OHLCV!
        assert await db.get_candle_count("COINDCX:SPOT:BTCUSDT") == 1
        assert await db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m") == []

        now_ms = 1_794_400_200_000
        old_open_ms = now_ms - (FOOTPRINT_RETENTION_DAYS + 1) * 86_400_000
        recent_open_ms = now_ms - 60_000

        batch_clusters = [
            FootprintClusterInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                product_type="SPOT",
                timeframe="1m",
                candle_open_ms=old_open_ms,
                price_level=72000.0,
                tick_size=0.01,
                bid_volume=1.0,
                ask_volume=2.0,
                delta=1.0,
                total_volume=3.0,
                trade_count=4,
                provenance="COINDCX_SPOT_LIVE_WS",
                is_complete=True,
                updated_at_ms=old_open_ms + 5000,
            ),
            FootprintClusterInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                product_type="SPOT",
                timeframe="1m",
                candle_open_ms=recent_open_ms,
                price_level=73700.0,
                tick_size=0.01,
                bid_volume=0.5,
                ask_volume=1.5,
                delta=1.0,
                total_volume=2.0,
                trade_count=2,
                provenance="COINDCX_SPOT_LIVE_WS",
                is_complete=True,
                updated_at_ms=recent_open_ms + 5000,
            ),
        ]
        batch_statuses = [
            FootprintCandleStatusInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                product_type="SPOT",
                timeframe="1m",
                candle_open_ms=old_open_ms,
                tick_size=0.01,
                total_bid_volume=1.0,
                total_ask_volume=2.0,
                candle_delta=1.0,
                total_volume=3.0,
                trade_count=4,
                provenance="COINDCX_SPOT_LIVE_WS",
                completeness_status="COMPLETE_LIVE",
                is_complete=True,
                updated_at_ms=old_open_ms + 5000,
            ),
            FootprintCandleStatusInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                product_type="SPOT",
                timeframe="1m",
                candle_open_ms=recent_open_ms,
                tick_size=0.01,
                total_bid_volume=0.5,
                total_ask_volume=1.5,
                candle_delta=1.0,
                total_volume=2.0,
                trade_count=2,
                provenance="COINDCX_SPOT_LIVE_WS",
                completeness_status="COMPLETE_LIVE",
                is_complete=True,
                updated_at_ms=recent_open_ms + 5000,
            ),
        ]

        res = await db.upsert_footprint_batch(batch_clusters, batch_statuses)
        assert res == {"clustersWritten": 2, "statusesWritten": 2}
        # Upserting same `(instrument_id, timeframe, candle_open_ms, price_level)` updates in-place (no duplicate!)
        batch_clusters[1].ask_volume = 2.0
        batch_clusters[1].delta = 1.5
        batch_clusters[1].total_volume = 2.5
        await db.upsert_footprint_batch([batch_clusters[1]], None)

        pruned = await db.prune_footprint_retention(retention_days=10, now_ms=now_ms)
        assert pruned["prunedClusters"] == 1
        assert pruned["prunedCandles"] == 1

        remaining = await db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m")
        assert len(remaining) == 1
        assert remaining[0]["candleOpenMs"] == recent_open_ms
        assert remaining[0]["levels"][0]["askVolume"] == pytest.approx(2.0)
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_footprint_backend_api_empty_forex_and_reconnect_gap(
    temp_settings: BackendSettings,
) -> None:
    """Verify REST endpoints report honest empty/unavailable states, merge live/DB data, and mark reconnect gaps."""
    app = create_app(temp_settings)
    headers = {"Authorization": f"Bearer {temp_settings.session_token}"}

    async with app.router.lifespan_context(app):
        # Seed a Futures instrument alongside default Spot catalog
        await app.state.db.sync_coindcx_instruments(
            [
                {
                    "id": "COINDCX:SPOT:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "Bitcoin / Tether (Spot)",
                    "asset_category": "CRYPTO",
                    "base_currency": "BTC",
                    "quote_currency": "USDT",
                    "data_provider": "COINDCX",
                    "product_type": "SPOT",
                    "provider_symbol": "BTCUSDT",
                    "provider_pair": "B-BTC_USDT",
                    "pip_size": 0.01,
                    "price_precision": 2,
                    "quantity_precision": 5,
                    "is_active": True,
                    "feed_status": "DISCOVERED_SPOT",
                },
                {
                    "id": "COINDCX:FUTURES:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "BTC / USDT Perpetual Futures",
                    "asset_category": "CRYPTO",
                    "base_currency": "BTC",
                    "quote_currency": "USDT",
                    "data_provider": "COINDCX",
                    "product_type": "FUTURES",
                    "provider_symbol": "BTCUSDT",
                    "provider_pair": "B-BTC_USDT",
                    "margin_currency": "USDT",
                    "pip_size": 0.1,
                    "price_precision": 1,
                    "quantity_precision": 3,
                    "is_active": True,
                    "feed_status": "DISCOVERED_FUTURES",
                },
            ]
        )
        # Seed historical OHLCV candles ONLY -> Footprint must still report no captured footprint!
        await app.state.db.insert_candles_batch(
            [
                CandleInput(
                    symbol="COINDCX:SPOT:BTCUSDT",
                    timeframe="1m",
                    open_time_ms=1_794_300_000_000,
                    open=73000,
                    high=73100,
                    low=72900,
                    close=73050,
                    volume=50,
                    is_complete=True,
                    source="COINDCX_SPOT_REST",
                )
            ]
        )

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            # Unauthorized request blocked
            unauth = await client.get("/api/v1/footprint?symbol=BTCUSDT&timeframe=1m")
            assert unauth.status_code == 401

            # Honest empty response when only OHLCV candles exist
            empty_fp = await client.get(
                "/api/v1/footprint",
                params={"instrumentId": "COINDCX:SPOT:BTCUSDT", "timeframe": "1m"},
                headers=headers,
            )
            assert empty_fp.status_code == 200
            empty_body = empty_fp.json()
            assert empty_body["hasData"] is False
            assert empty_body["candles"] == []
            assert empty_body["historicalFootprintAvailable"] is False

            # Forex rejected cleanly (quotes != executed trades)
            fx_fp = await client.get(
                "/api/v1/footprint",
                params={"instrumentId": "EXNESS:FOREX:EURUSD", "timeframe": "1m"},
                headers=headers,
            )
            assert fx_fp.status_code == 200
            assert fx_fp.json()["hasData"] is False
            assert fx_fp.json()["aggressorMethod"] == "UNAVAILABLE"

            # Feed live Spot trade via MarketDataService + mark reconnect gap
            svc: MarketDataService = app.state.market_service
            base_ms = 1_794_400_200_000
            svc.footprint_engine.register_series(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                product_type="SPOT",
                timeframe="1m",
                tick_size=0.01,
                capture_started_ms=base_ms,
            )
            recent_trades = parse_coindcx_recent_trades(
                [{"p": "73710.12", "q": "0.4", "T": base_ms + 500, "m": 0}],
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider_pair="B-BTC_USDT",
                product_type="SPOT",
            )
            svc.footprint_engine.apply_trade(
                recent_trades[0],
                provenance_override="COINDCX_RECENT_REST_BACKFILL",
                completeness_override="RECENT_TRADES_ONLY",
                force_missing_data=True,
            )
            await svc._on_live_trade(
                _make_trade(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    product_type="SPOT",
                    trade_id="live-spot-1",
                    price=73710.12,
                    quantity=0.6,
                    timestamp_ms=base_ms + 1200,
                    is_buyer_maker=True,
                )
            )
            svc.footprint_engine.mark_reconnect_gap(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                timeframe="1m",
                gap_start_ms=base_ms + 2000,
                gap_end_ms=base_ms + 8000,
            )
            await svc.flush_footprint_batches()

            fp_resp = await client.get(
                "/api/v1/footprint",
                params={"instrumentId": "COINDCX:SPOT:BTCUSDT", "timeframe": "1m"},
                headers=headers,
            )
            assert fp_resp.status_code == 200
            fp_data = fp_resp.json()
            assert fp_data["hasData"] is True
            assert fp_data["count"] == 1
            candle = fp_data["candles"][0]
            assert candle["completenessStatus"] == "PARTIAL_RECONNECT_GAP"
            assert candle["hasMissingData"] is True
            assert candle["totalAskVolume"] == pytest.approx(0.4)
            assert candle["totalBidVolume"] == pytest.approx(0.6)
            assert candle["candleDelta"] == pytest.approx(-0.2)

            latest_resp = await client.get(
                "/api/v1/footprint/latest",
                params={"instrumentId": "COINDCX:SPOT:BTCUSDT", "timeframe": "1m"},
                headers=headers,
            )
            assert latest_resp.status_code == 200
            assert latest_resp.json()["available"] is True

            avail_resp = await client.get(
                "/api/v1/footprint/availability",
                params={
                    "instrumentId": "COINDCX:SPOT:BTCUSDT",
                    "timeframe": "1m",
                    "startTimeMs": base_ms - 86_400_000,
                },
                headers=headers,
            )
            assert avail_resp.status_code == 200
            avail = avail_resp.json()
            assert avail["hasCapturedFootprint"] is True
            assert avail["historicalFootprintAvailable"] is False
            assert avail["requestedRangeHasMissingHistory"] is True


@pytest.mark.asyncio
async def test_live_coindcx_spot_and_futures_footprint_stream_capture(
    temp_settings: BackendSettings,
) -> None:
    """Real feed test: capture live CoinDCX Spot & Futures trades and persist isolated Footprint clusters."""
    app = create_app(temp_settings)
    headers = {"Authorization": f"Bearer {temp_settings.session_token}"}

    async with app.router.lifespan_context(app):
        await app.state.db.sync_coindcx_instruments(
            [
                {
                    "id": "COINDCX:SPOT:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "Bitcoin / Tether (Spot)",
                    "asset_category": "CRYPTO",
                    "base_currency": "BTC",
                    "quote_currency": "USDT",
                    "data_provider": "COINDCX",
                    "product_type": "SPOT",
                    "provider_symbol": "BTCUSDT",
                    "provider_pair": "B-BTC_USDT",
                    "pip_size": 0.01,
                    "price_precision": 2,
                    "quantity_precision": 5,
                    "is_active": True,
                    "feed_status": "DISCOVERED_SPOT",
                },
                {
                    "id": "COINDCX:FUTURES:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "BTC / USDT Perpetual Futures",
                    "asset_category": "CRYPTO",
                    "base_currency": "BTC",
                    "quote_currency": "USDT",
                    "data_provider": "COINDCX",
                    "product_type": "FUTURES",
                    "provider_symbol": "BTCUSDT",
                    "provider_pair": "B-BTC_USDT",
                    "margin_currency": "USDT",
                    "pip_size": 0.1,
                    "price_precision": 1,
                    "quantity_precision": 3,
                    "is_active": True,
                    "feed_status": "DISCOVERED_FUTURES",
                },
            ]
        )

        svc: MarketDataService = app.state.market_service
        svc.footprint_engine.register_series(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            product_type="SPOT",
            timeframe="1m",
            tick_size=0.01,
        )
        svc.footprint_engine.register_series(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            symbol="BTCUSDT",
            product_type="FUTURES",
            timeframe="1m",
            tick_size=0.1,
        )
        svc.candle_engine.get_or_create_series(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            product_type="SPOT",
            base_currency="BTC",
            timeframe="1m",
        )
        svc.candle_engine.get_or_create_series(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            symbol="BTCUSDT",
            product_type="FUTURES",
            base_currency="BTC",
            timeframe="1m",
        )

        try:
            async with asyncio.timeout(25.0):
                await svc.spot_ws.subscribe(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider_pair="B-BTC_USDT",
                )
                await svc.futures_ws.subscribe(
                    instrument_id="COINDCX:FUTURES:BTCUSDT",
                    symbol="BTCUSDT",
                    provider_pair="B-BTC_USDT",
                )

                for _ in range(200):
                    spot_fp = svc.footprint_engine.get_latest_candle(
                        instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m"
                    )
                    fut_fp = svc.footprint_engine.get_latest_candle(
                        instrument_id="COINDCX:FUTURES:BTCUSDT", timeframe="1m"
                    )
                    if (
                        spot_fp
                        and fut_fp
                        and spot_fp["tradeCount"] >= 1
                        and fut_fp["tradeCount"] >= 1
                    ):
                        break
                    await asyncio.sleep(0.1)

                await svc.flush_footprint_batches()

                transport = httpx.ASGITransport(app=app)
                async with httpx.AsyncClient(
                    transport=transport, base_url="http://127.0.0.1"
                ) as client:
                    s_resp = await client.get(
                        "/api/v1/footprint/latest",
                        params={"instrumentId": "COINDCX:SPOT:BTCUSDT", "timeframe": "1m"},
                        headers=headers,
                    )
                    f_resp = await client.get(
                        "/api/v1/footprint/latest",
                        params={"instrumentId": "COINDCX:FUTURES:BTCUSDT", "timeframe": "1m"},
                        headers=headers,
                    )
                    assert s_resp.status_code == 200
                    assert f_resp.status_code == 200
                    s_body = s_resp.json()
                    f_body = f_resp.json()
                    assert s_body["available"] is True
                    assert f_body["available"] is True
                    assert s_body["candle"]["productType"] == "SPOT"
                    assert f_body["candle"]["productType"] == "FUTURES"
                    assert s_body["candle"]["totalVolume"] > 0
                    assert f_body["candle"]["totalVolume"] > 0
                    assert s_body["candle"]["totalAskVolume"] - s_body["candle"]["totalBidVolume"] == pytest.approx(
                        s_body["candle"]["candleDelta"]
                    )
                    assert f_body["candle"]["totalAskVolume"] - f_body["candle"]["totalBidVolume"] == pytest.approx(
                        f_body["candle"]["candleDelta"]
                    )
        finally:
            await svc.stop_live_streams()
