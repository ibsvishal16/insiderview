"""Phase 8.1 Tests — Historical L2 Heatmap Persistence, Gap Integrity, Retention & Isolation."""

from __future__ import annotations

from pathlib import Path
import time

import aiosqlite
import httpx
import pytest

from app.config import BackendSettings
from app.db import (
    SCHEMA_VERSION,
    DatabaseManager,
    HeatmapSnapshotInput,
)
from app.market_data.heatmap_store import (
    HeatmapSnapshotCollector,
    aggregate_levels_by_step,
)
from app.market_data.orderbook_engine import OrderBookEngine
from app.server import create_app


@pytest.fixture
def temp_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54333,
        session_token="phase81-heatmap-secret-token-0123456789",
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )


@pytest.mark.asyncio
async def test_schema_v4_to_v5_non_destructive_upgrade_and_heatmap_retention(tmp_path: Path) -> None:
    db_path = tmp_path / "upgrade_v4_v5.db"
    async with aiosqlite.connect(str(db_path)) as raw:
        await raw.executescript(
            """
            CREATE TABLE application_metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL);
            INSERT INTO application_metadata VALUES ('schema_version', '4', '2026-11-11T00:00:00Z');
            CREATE TABLE instruments (
                id TEXT PRIMARY KEY NOT NULL, symbol TEXT NOT NULL, display_name TEXT NOT NULL,
                asset_category TEXT NOT NULL, base_currency TEXT NOT NULL, quote_currency TEXT NOT NULL,
                data_provider TEXT NOT NULL, product_type TEXT NOT NULL DEFAULT 'SPOT',
                provider_symbol TEXT NOT NULL DEFAULT '', provider_pair TEXT NOT NULL DEFAULT '',
                margin_currency TEXT, pip_size REAL NOT NULL, price_precision INTEGER NOT NULL,
                quantity_precision INTEGER NOT NULL DEFAULT 4, is_active INTEGER NOT NULL DEFAULT 1,
                feed_status TEXT NOT NULL DEFAULT 'OFFLINE_CATALOG', last_discovered_at TEXT,
                provider_metadata_json TEXT, created_at TEXT NOT NULL
            );
            CREATE TABLE candles (
                id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id TEXT NOT NULL, symbol TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT 'COINDCX', product_type TEXT NOT NULL DEFAULT 'SPOT',
                timeframe TEXT NOT NULL, open_time_ms INTEGER NOT NULL, open REAL NOT NULL,
                high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
                is_complete INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL, ingested_at TEXT NOT NULL
            );
            CREATE TABLE data_gaps (
                id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id TEXT NOT NULL, symbol TEXT NOT NULL,
                timeframe TEXT NOT NULL, gap_start_ms INTEGER NOT NULL, gap_end_ms INTEGER NOT NULL,
                detected_at TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 0, notes TEXT
            );
            INSERT INTO instruments (id, symbol, display_name, asset_category, base_currency, quote_currency,
                data_provider, product_type, provider_symbol, provider_pair, pip_size, price_precision, created_at)
            VALUES ('COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'Bitcoin Spot', 'CRYPTO', 'BTC', 'USDT',
                'COINDCX', 'SPOT', 'BTCUSDT', 'B-BTC_USDT', 0.01, 2, '2026-11-11T00:00:00Z');
            INSERT INTO candles (instrument_id, symbol, timeframe, open_time_ms, open, high, low, close, volume, source, ingested_at)
            VALUES ('COINDCX:SPOT:BTCUSDT', 'BTCUSDT', '1h', 1794400000000, 90000, 90100, 89900, 90050, 12.5, 'TEST', '2026-11-11T00:00:00Z');
            """
        )
        await raw.commit()

    db = DatabaseManager(db_path)
    await db.initialize()
    try:
        assert await db.get_schema_version() == SCHEMA_VERSION == "6"
        assert await db.get_journal_mode() == "wal"
        tables = await db.get_tables()
        assert "orderbook_heatmap_snapshots" in tables
        # Existing v4 candle row must remain intact
        assert await db.get_candle_count("COINDCX:SPOT:BTCUSDT") == 1

        # Insert 5 heatmap snapshots across 30 hours & verify age retention pruning
        t_latest = 1_794_500_000_000
        snaps = [
            HeatmapSnapshotInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider="COINDCX",
                product_type="SPOT",
                timestamp_ms=t_latest - (30 * 3_600_000) + i * 2000,
                tick_size=0.01,
                best_bid=90000.0,
                best_ask=90005.0,
                midpoint=90002.5,
                sequence_vs=10 + i,
                bids=[[90000.0, 2.5 + i]],
                asks=[[90005.0, 3.0 + i]],
                provenance="COINDCX_SPOT_L2_SNAPSHOT",
                completeness_status="COMPLETE",
            )
            for i in range(3)
        ] + [
            HeatmapSnapshotInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider="COINDCX",
                product_type="SPOT",
                timestamp_ms=t_latest - i * 2000,
                tick_size=0.01,
                best_bid=90010.0,
                best_ask=90015.0,
                midpoint=90012.5,
                sequence_vs=100 + i,
                bids=[[90010.0, 4.0]],
                asks=[[90015.0, 5.0]],
                provenance="COINDCX_SPOT_L2_SNAPSHOT",
                completeness_status="COMPLETE",
            )
            for i in range(2)
        ]
        written = await db.insert_heatmap_snapshots(snaps)
        assert written == 5

        prune_res = await db.prune_expired_heatmap_snapshots(
            retention_hours=24,
            now_ms=t_latest,
            instrument_id="COINDCX:SPOT:BTCUSDT",
        )
        assert prune_res["prunedByAge"] == 3

        q = await db.query_heatmap_snapshots(instrument_id="COINDCX:SPOT:BTCUSDT")
        assert len(q["snapshots"]) == 2
        assert q["captureRange"]["snapshotCount"] == 2
        assert q["captureRange"]["measuredPayloadBytes"] > 0
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_heatmap_collector_downsampling_reconnect_gaps_and_spot_futures_isolation(
    temp_settings: BackendSettings,
) -> None:
    app = create_app(temp_settings)
    async with app.router.lifespan_context(app):
        await app.state.db.sync_coindcx_instruments(
            [
                {
                    "id": "COINDCX:SPOT:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "Bitcoin Spot",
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
                    "display_name": "Bitcoin Futures",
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

        ob = OrderBookEngine()
        collector = HeatmapSnapshotCollector(capture_interval_ms=2_000, max_levels_per_side=10)
        t0 = 1_794_500_000_000

        # 1. Spot & Futures books with > 10 levels on Spot -> Spot flags PARTIAL_DEPTH_CAPPED cleanly
        spot_bids = [(90000.0 - i * 2.0, 1.0 + i * 0.5) for i in range(15)]
        spot_asks = [(90010.0 + i * 2.0, 2.0 + i * 0.25) for i in range(15)]
        ob.apply_rest_snapshot(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="SPOT",
            provider_pair="B-BTC_USDT",
            tick_size=0.01,
            bids=spot_bids,
            asks=spot_asks,
            vs=10,
            ts_ms=t0,
            now_ms=t0,
        )
        ob.apply_rest_snapshot(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="FUTURES",
            provider_pair="B-BTC_USDT",
            tick_size=0.1,
            bids=[(90100.0, 12.0), (90095.0, 8.0)],
            asks=[(90110.0, 14.0), (90115.0, 9.0)],
            vs=20,
            ts_ms=t0,
            now_ms=t0,
        )

        spot_book = ob.get_book("COINDCX:SPOT:BTCUSDT")
        fut_book = ob.get_book("COINDCX:FUTURES:BTCUSDT")
        assert spot_book is not None and fut_book is not None

        c1 = collector.capture_from_book(spot_book, now_ms=t0)
        assert c1 is not None and c1["completenessStatus"] == "PARTIAL_DEPTH_CAPPED"
        assert len(c1["bids"]) == 10
        assert collector.capture_from_book(spot_book, now_ms=t0 + 500) is None  # throttled inside 2s window

        cf = collector.capture_from_book(fut_book, now_ms=t0)
        assert cf is not None and cf["completenessStatus"] == "COMPLETE"

        # 2. Simulate Spot disconnect & reconnect gap (t0+3000 -> t0+12000) without affecting Futures
        collector.record_gap_start("COINDCX:SPOT:BTCUSDT", ts_ms=t0 + 3_000)
        spot_book.mark_stale("WS disconnected")
        assert collector.capture_from_book(spot_book, now_ms=t0 + 5_000) is None

        ob.apply_rest_snapshot(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="SPOT",
            provider_pair="B-BTC_USDT",
            tick_size=0.01,
            bids=[(90020.0, 6.0)],
            asks=[(90025.0, 7.5)],
            vs=50,
            ts_ms=t0 + 12_000,
            now_ms=t0 + 12_000,
        )
        c2 = collector.capture_from_book(spot_book, now_ms=t0 + 12_000)
        assert c2 is not None
        await collector.flush_to_db(app.state.db)

        # Verify Spot view contains real columns + explicit non-interpolated RECONNECT_GAP
        spot_view = await collector.query_heatmap_view(
            db=app.state.db,
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="SPOT",
            price_step=5.0,
        )
        assert spot_view["available"] is True
        assert len(spot_view["gaps"]) == 1
        assert spot_view["gaps"][0]["startMs"] == t0 + 3_000
        assert spot_view["gaps"][0]["endMs"] == t0 + 12_000
        gap_cols = [c for c in spot_view["columns"] if c["hasMissingData"]]
        assert len(gap_cols) == 1
        assert gap_cols[0]["bids"] == [] and gap_cols[0]["asks"] == []

        # Futures remains strictly isolated with zero gaps and its own prices (90100 vs 90020)
        fut_view = await collector.query_heatmap_view(
            db=app.state.db,
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="FUTURES",
        )
        assert fut_view["gaps"] == []
        assert fut_view["columns"][0]["bids"][0][0] == 90100.0


def test_aggregate_levels_by_step_preserves_bid_ask_boundary() -> None:
    bids = [[89999.0, 1.5], [89996.0, 2.5], [89994.0, 1.0]]
    asks = [[90001.0, 1.2], [90004.0, 0.8], [90006.0, 2.0]]
    assert aggregate_levels_by_step(bids, 5.0, "bid") == [[89995.0, 4.0], [89990.0, 1.0]]
    assert aggregate_levels_by_step(asks, 5.0, "ask") == [[90005.0, 2.0], [90010.0, 2.0]]


@pytest.mark.asyncio
async def test_heatmap_endpoint_disabled_and_no_background_collection_while_preserving_db_history(
    temp_settings: BackendSettings,
) -> None:
    app = create_app(temp_settings)
    async with app.router.lifespan_context(app):
        await app.state.db.sync_coindcx_instruments(
            [
                {
                    "id": "COINDCX:SPOT:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "Bitcoin Spot",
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
                }
            ]
        )
        ms = app.state.market_service
        # Background Heatmap collector & flush loop must NOT be active
        assert ms.heatmap_collector is None
        assert not hasattr(ms, "_heatmap_flush_task")

        # Seed existing historical snapshot row directly -> DB records stay intact
        await app.state.db.insert_heatmap_snapshots(
            [
                HeatmapSnapshotInput(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider="COINDCX",
                    product_type="SPOT",
                    timestamp_ms=1_794_499_990_000,
                    tick_size=0.01,
                    best_bid=89995.0,
                    best_ask=90005.0,
                    midpoint=90000.0,
                    sequence_vs=10,
                    bids=[[89995.0, 5.0]],
                    asks=[[90005.0, 6.0]],
                    provenance="COINDCX_SPOT_L2_SNAPSHOT",
                    completeness_status="COMPLETE",
                )
            ]
        )

        ms.orderbook_engine.ensure_book(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="SPOT",
            provider_pair="B-BTC_USDT",
            tick_size=0.01,
        )
        # Live depth events must NOT append any new heatmap snapshot rows
        await ms._on_live_depth_event(
            "SPOT",
            "COINDCX:SPOT:BTCUSDT",
            "depth-snapshot",
            {"vs": 20, "bids": {"90000.0": "8.5"}, "asks": {"90010.0": "9.5"}},
            1_794_500_000_000,
        )
        persisted = await app.state.db.query_heatmap_snapshots(instrument_id="COINDCX:SPOT:BTCUSDT")
        assert persisted["captureRange"]["snapshotCount"] == 1

        headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://127.0.0.1:54333",
        ) as client:
            r_spot = await client.get(
                "/api/v1/orderbook/heatmap",
                params={"instrumentId": "COINDCX:SPOT:BTCUSDT"},
                headers=headers,
            )
            assert r_spot.status_code == 404
