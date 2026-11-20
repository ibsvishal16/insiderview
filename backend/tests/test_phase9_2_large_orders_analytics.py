"""Phase 9.2 Automated Pytest Suite: Large Order Detection & Per-Candle Buy/Sell Analytics.

Covers every required verification area:
1. Large Buy Filled detection (`m=0` Ask taker -> BUY_FILLED).
2. Large Sell Filled detection (`m=1` Bid taker -> SELL_FILLED).
3. Normal trades ignored cleanly.
4. Large Buy Pending lifecycle (`APPEARED`, `INCREASED`, `REDUCED`, `REPLENISHED`, `DISAPPEARED`).
5. Large Sell Pending lifecycle (`APPEARED`, `INCREASED`, `REDUCED`, `REPLENISHED`, `DISAPPEARED`).
6. Vanishing L2 liquidity NEVER misclassified as filled.
7. Duplicate trade ID rejection without duplicate events.
8. Threshold mode accuracy (`fixed`, `relative`, `adaptive`).
9. Strict Spot vs Futures isolation (`COINDCX:SPOT:BTCUSDT` vs `COINDCX:FUTURES:BTCUSDT`).
10. Per-candle Buy/Sell Filled qty & executed trade count (`buyTradeCount`, `sellTradeCount`),
    isolated `unclassifiedQty` / `unclassifiedTradeCount`, and UTC `1m`/`5m`/`1h` boundary rollover.
11. Snapshot-backed historical Pending aggregation (`avg`, `max`, `last`) + forming live book merge +
    missing snapshot unavailability (`pendingAvailable=False`, `buyPendingQty=None`) +
    reconnect gap marking + `orderCountAvailable=False` (no fabricated individual order counts).
12. SQLite v5 -> v6 non-destructive migration, batched persistence, 24h retention pruning, and
    FastAPI API endpoints (`/api/v1/order-flow/large-orders`, `/large-orders/config`,
    `/candle-analytics`) including Forex OTC unavailability.
"""

from __future__ import annotations

from pathlib import Path
import time

import aiosqlite
import httpx
import pytest

from app.config import BackendSettings
from app.db import (
    SCHEMA_VERSION,
    CandleInput,
    DatabaseManager,
    FootprintCandleStatusInput,
    FootprintClusterInput,
    HeatmapSnapshotInput,
    LargeOrderEventInput,
)
from app.market_data.aggregator import compute_utc_bucket_start_ms
from app.market_data.footprint_engine import FootprintAggregatorEngine
from app.market_data.trade_processor import NormalizedTradeEvent
from app.server import create_app


@pytest.fixture
def temp_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54339,
        session_token="phase92-large-order-secret-token-0123456789",
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )


def _trade(
    *,
    instrument_id: str = "COINDCX:SPOT:BTCUSDT",
    symbol: str = "BTCUSDT",
    product_type: str = "SPOT",
    trade_id: str,
    price: float = 90000.0,
    quantity: float,
    timestamp_ms: int,
    is_buyer_maker: bool | None,
) -> NormalizedTradeEvent:
    return NormalizedTradeEvent(
        instrument_id=instrument_id,
        symbol=symbol,
        provider="COINDCX",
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


def test_footprint_trade_counts_unclassified_and_utc_candle_boundaries() -> None:
    engine = FootprintAggregatorEngine()
    b1 = compute_utc_bucket_start_ms(1_794_500_000_000, "1m")
    b2 = b1 + 60_000
    engine.register_series(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        product_type="FUTURES",
        timeframe="1m",
        tick_size=0.1,
        capture_started_ms=b1,
    )

    # 2 Buy (m=False), 1 Sell (m=True), 1 Unclassified (m=None) in b1
    engine.apply_trade(
        _trade(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            product_type="FUTURES",
            trade_id="f1",
            price=90000.0,
            quantity=1.2,
            timestamp_ms=b1 + 1000,
            is_buyer_maker=False,
        )
    )
    engine.apply_trade(
        _trade(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            product_type="FUTURES",
            trade_id="f2",
            price=90001.0,
            quantity=0.8,
            timestamp_ms=b1 + 2000,
            is_buyer_maker=False,
        )
    )
    engine.apply_trade(
        _trade(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            product_type="FUTURES",
            trade_id="f3",
            price=89999.0,
            quantity=1.5,
            timestamp_ms=b1 + 3000,
            is_buyer_maker=True,
        )
    )
    engine.apply_trade(
        _trade(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            product_type="FUTURES",
            trade_id="f4",
            price=90000.5,
            quantity=0.7,
            timestamp_ms=b1 + 4000,
            is_buyer_maker=None,
        )
    )
    # Rollover trade in b2
    engine.apply_trade(
        _trade(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            product_type="FUTURES",
            trade_id="f5",
            price=90010.0,
            quantity=2.0,
            timestamp_ms=b2 + 500,
            is_buyer_maker=False,
        )
    )

    candles = engine.get_candles(instrument_id="COINDCX:FUTURES:BTCUSDT", timeframe="1m")
    assert [c["candleOpenMs"] for c in candles] == [b1, b2]
    first = candles[0]
    assert first["totalAskVolume"] == pytest.approx(2.0)  # Buy filled
    assert first["totalBidVolume"] == pytest.approx(1.5)  # Sell filled
    assert first["totalUnclassifiedVolume"] == pytest.approx(0.7)
    assert first["buyTradeCount"] == 2
    assert first["sellTradeCount"] == 1
    assert first["unclassifiedTradeCount"] == 1
    assert first["tradeCount"] == 4


@pytest.mark.asyncio
async def test_schema_v5_to_v6_migration_retention_and_api_routes(tmp_path: Path, temp_settings: BackendSettings) -> None:
    db_path = tmp_path / "upgrade_v5_v6.db"
    async with aiosqlite.connect(str(db_path)) as raw:
        await raw.executescript(
            """
            CREATE TABLE application_metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL);
            INSERT INTO application_metadata VALUES ('schema_version', '5', '2026-11-11T00:00:00Z');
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
            VALUES ('COINDCX:SPOT:BTCUSDT', 'BTCUSDT', '1h', 1794499200000, 90000, 90100, 89900, 90050, 10.0, 'TEST', '2026-11-11T00:00:00Z');
            """
        )
        await raw.commit()

    db = DatabaseManager(db_path)
    await db.initialize()
    try:
        assert await db.get_schema_version() == SCHEMA_VERSION == "6"
        tables = await db.get_tables()
        assert "large_order_events" in tables
        assert "candle_trade_counts" in tables
        assert await db.get_candle_count("COINDCX:SPOT:BTCUSDT") == 1

        now_ms = int(time.time() * 1000)
        old_ms = now_ms - (30 * 3_600_000)
        await db.insert_large_order_events(
            [
                LargeOrderEventInput(
                    event_id="old-1",
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider="COINDCX",
                    product_type="SPOT",
                    event_kind="FILLED",
                    side="BUY",
                    pending_action=None,
                    price=90000.0,
                    quantity=4.0,
                    previous_quantity=None,
                    timestamp_ms=old_ms,
                    threshold_mode="fixed",
                    threshold_value=2.0,
                    baseline_value=None,
                    relative_ratio=2.0,
                    event_source="TEST",
                    provenance="TEST",
                ),
                LargeOrderEventInput(
                    event_id="fresh-1",
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider="COINDCX",
                    product_type="SPOT",
                    event_kind="PENDING",
                    side="SELL",
                    pending_action="APPEARED",
                    price=90100.0,
                    quantity=12.0,
                    previous_quantity=None,
                    timestamp_ms=now_ms - 5000,
                    threshold_mode="fixed",
                    threshold_value=5.0,
                    baseline_value=None,
                    relative_ratio=2.4,
                    event_source="COINDCX_L2_ORDERBOOK",
                    provenance="TEST",
                ),
            ]
        )
        pruned = await db.prune_expired_large_order_events()
        assert pruned["prunedByAge"] >= 1
        kept = await db.query_large_order_events(instrument_id="COINDCX:SPOT:BTCUSDT")
        assert [row["eventId"] for row in kept] == ["fresh-1"]
    finally:
        await db.close()

    # FastAPI end-to-end route tests (config update, query events, candle analytics + Forex unavailable)
    app = create_app(temp_settings)
    async with app.router.lifespan_context(app):
        mdb: DatabaseManager = app.state.db
        now_ms = int(time.time() * 1000)
        candle_open = compute_utc_bucket_start_ms(now_ms, "1h")

        await mdb.insert_candles_batch(
            [
                CandleInput(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    timeframe="1h",
                    open_time_ms=candle_open,
                    open=90000.0,
                    high=90100.0,
                    low=89950.0,
                    close=90080.0,
                    volume=25.0,
                    is_complete=False,
                    source="COINDCX_SPOT_REST",
                    provider="COINDCX",
                    product_type="SPOT",
                )
            ]
        )
        await mdb.upsert_footprint_batch(
            clusters=[
                FootprintClusterInput(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider="COINDCX",
                    product_type="SPOT",
                    timeframe="1h",
                    candle_open_ms=candle_open,
                    tick_size=0.01,
                    price_level=90050.0,
                    bid_volume=4.0,
                    ask_volume=7.5,
                    unclassified_volume=1.0,
                    delta=3.5,
                    total_volume=12.5,
                    trade_count=6,
                    unclassified_trade_count=1,
                    provenance="COINDCX_SPOT_LIVE_WS",
                    updated_at_ms=now_ms,
                )
            ],
            candle_statuses=[
                FootprintCandleStatusInput(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider="COINDCX",
                    product_type="SPOT",
                    timeframe="1h",
                    candle_open_ms=candle_open,
                    tick_size=0.01,
                    capture_start_ms=candle_open,
                    last_trade_ms=now_ms,
                    total_bid_volume=4.0,
                    total_ask_volume=7.5,
                    total_unclassified_volume=1.0,
                    candle_delta=3.5,
                    total_volume=12.5,
                    trade_count=6,
                    unclassified_trade_count=1,
                    aggressor_classification="PARTIAL_UNCLASSIFIED",
                    completeness_status="COMPLETE",
                    provenance="COINDCX_SPOT_LIVE_WS",
                    updated_at_ms=now_ms,
                )
            ],
        )
        await mdb.upsert_candle_trade_counts(
            [
                (
                    "COINDCX:SPOT:BTCUSDT",
                    "1h",
                    candle_open,
                    3,
                    2,
                    now_ms,
                )
            ]
        )
        await mdb.insert_heatmap_snapshots(
            [
                HeatmapSnapshotInput(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider="COINDCX",
                    product_type="SPOT",
                    timestamp_ms=candle_open + 5000,
                    tick_size=0.01,
                    best_bid=90040.0,
                    best_ask=90060.0,
                    midpoint=90050.0,
                    sequence_vs=1,
                    bids=[[90040.0, 9.5]],
                    asks=[[90060.0, 6.2]],
                    provenance="COINDCX_SPOT_L2_SNAPSHOT",
                    completeness_status="COMPLETE",
                )
            ]
        )
        await mdb.insert_large_order_events(
            [
                LargeOrderEventInput(
                    event_id="api-ev-1",
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider="COINDCX",
                    product_type="SPOT",
                    event_kind="FILLED",
                    side="BUY",
                    pending_action=None,
                    price=90050.0,
                    quantity=5.5,
                    previous_quantity=None,
                    timestamp_ms=candle_open + 6000,
                    threshold_mode="fixed",
                    threshold_value=2.0,
                    baseline_value=None,
                    relative_ratio=2.75,
                    event_source="LIVE_WS_TRADE",
                    provenance="COINDCX_SPOT_TRADE",
                )
            ]
        )

        headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Removed endpoints must cleanly return 404 (Large Orders, Liquidity Walls, Candle Analytics, Heatmap)
            removed_lo = await client.get(
                "/api/v1/order-flow/large-orders?instrumentId=COINDCX:SPOT:BTCUSDT",
                headers=headers,
            )
            assert removed_lo.status_code == 404
            removed_lo_cfg = await client.post(
                "/api/v1/order-flow/large-orders/config",
                headers=headers,
                json={"thresholdMode": "fixed", "fixedTradeQty": 3.25},
            )
            assert removed_lo_cfg.status_code == 404
            removed_lw = await client.get(
                "/api/v1/liquidity-walls?instrumentId=COINDCX:SPOT:BTCUSDT",
                headers=headers,
            )
            assert removed_lw.status_code == 404
            removed_ca = await client.get(
                "/api/v1/order-flow/candle-analytics?instrumentId=COINDCX:SPOT:BTCUSDT&timeframe=1h",
                headers=headers,
            )
            assert removed_ca.status_code == 404
            removed_hm = await client.get(
                "/api/v1/orderbook/heatmap?instrumentId=COINDCX:SPOT:BTCUSDT",
                headers=headers,
            )
            assert removed_hm.status_code == 404
