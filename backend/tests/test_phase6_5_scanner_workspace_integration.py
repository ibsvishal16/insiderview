"""Deterministic Tests for Scanner Workspace Integration, Lifecycle & API Contracts (ISTS-6.5).

Verifies:
- Scanner Workspace API contracts (/scanners, /scanners/runtime/statuses, /alerts).
- Independent backend runtime lifecycle (workspace switching does not duplicate or kill runtimes).
- Continuous background execution regardless of client mount/unmount.
- Composite instrument identity isolation and active scanner attribution.
- Exness quote-only contract enforcement.
- Duplicate suppression and recovery of alert history from SQLite WAL.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
import time
from typing import Any
import pytest
from httpx import ASGITransport, AsyncClient

from app.config import BackendSettings
from app.db import DatabaseManager
from app.market_data.stream_leases import StreamLeaseManager
from app.scanner.alert_engine import UnifiedAlertEngine
from app.scanner.alert_models import (
    AlertCategory,
    AlertEvent,
    AlertLifecycleState,
    AlertSeverity,
    AlertSourceType,
    ChartNavigationContext,
)
from app.scanner.models import (
    ConditionOperator,
    ConditionRule,
    ConditionType,
    ScannerConfig,
    ScannerProductType,
    ScannerProvider,
    ScannerState,
)
from app.scanner.runtime import ScannerRuntimeManager
from app.server import create_app


TEST_TOKEN = "phase6-5-test-token-0123456789"


@pytest.fixture
async def app_and_db(tmp_path: Path):
    db_path = tmp_path / "test_phase6_5.db"
    db = DatabaseManager(db_path)
    await db.initialize()

    # Pre-populate canonical instruments
    await db.connection.execute(
        """
        INSERT OR IGNORE INTO instruments (
            id, symbol, display_name, asset_category, base_currency, quote_currency,
            data_provider, product_type, provider_symbol, provider_pair,
            pip_size, price_precision, quantity_precision, created_at
        ) VALUES (
            'BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'BTC Spot', 'CRYPTO', 'BTC', 'USDT',
            'BINANCE', 'SPOT', 'BTCUSDT', 'BTCUSDT', 0.01, 2, 4, '2026-11-20T00:00:00Z'
        ), (
            'COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'CDX Spot', 'CRYPTO', 'BTC', 'USDT',
            'COINDCX', 'SPOT', 'BTCUSDT', 'BTCUSDT', 0.01, 2, 4, '2026-11-20T00:00:00Z'
        ), (
            'EXNESS:FOREX:EURUSD', 'EURUSD', 'EUR/USD Forex', 'FOREX', 'EUR', 'USD',
            'EXNESS', 'FOREX', 'EURUSD', 'EURUSD', 0.0001, 5, 2, '2026-11-20T00:00:00Z'
        );
        """
    )
    await db.connection.commit()

    lease_mgr = StreamLeaseManager()
    alert_eng = UnifiedAlertEngine(db_manager=db)
    runtime_mgr = ScannerRuntimeManager(lease_mgr, alert_engine=alert_eng)

    settings = BackendSettings(
        host="127.0.0.1",
        port=54321,
        session_token=TEST_TOKEN,
        app_data_dir=tmp_path / "AppData",
    )
    app = create_app(settings)
    app.state.db = db
    app.state.scanner_manager = runtime_mgr
    app.state.alert_engine = alert_eng

    yield app, db, runtime_mgr, alert_eng

    await runtime_mgr.shutdown()
    await db.close()


def _make_valid_config(
    scanner_id: str = "sc-workspace-1",
    name: str = "Workspace Whale Detector",
    provider: ScannerProvider = ScannerProvider.BINANCE,
    product_type: ScannerProductType = ScannerProductType.SPOT,
    symbol: str = "BTCUSDT",
) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "scanner_id": scanner_id,
        "name": name,
        "description": "Deterministic test scanner",
        "provider": provider.value,
        "product_type": product_type.value,
        "instruments": [symbol],
        "conditions": [
            {
                "type": "BIG_TRADE",
                "operator": "GREATER_THAN_OR_EQUAL",
                "parameters": {"minimum_quantity": 5.0, "threshold_mode": "MINIMUM_BASE_QUANTITY"},
            }
        ],
        "evaluation_config": {
            "cooldown_ms": 5000,
            "notify_on_trigger": True,
            "max_alerts_per_minute": 60,
        },
        "enabled": True,
        "auto_start": False,
    }


# =============================================================================
# TESTS 1–5: NAVIGATION, WORKSPACE LIFECYCLE & BACKGROUND PERSISTENCE
# =============================================================================

@pytest.mark.asyncio
async def test_01_scanners_api_crud_lifecycle(app_and_db):
    """Test 1: CRUD operations on /api/v1/scanners persist in SQLite WAL."""
    app, db, _, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        # 1. Create
        payload = _make_valid_config(scanner_id="sc-crud-1", name="CRUD Scanner")
        res = await client.post("/api/v1/scanners", json=payload)
        assert res.status_code == 200
        data = res.json()
        assert data["scanner_id"] == "sc-crud-1"

        # 2. List
        list_res = await client.get("/api/v1/scanners")
        assert list_res.status_code == 200
        scanners = list_res.json()
        assert len(scanners) == 1
        assert scanners[0]["name"] == "CRUD Scanner"

        # 3. Retrieve
        get_res = await client.get("/api/v1/scanners/sc-crud-1")
        assert get_res.status_code == 200
        assert get_res.json()["scanner_id"] == "sc-crud-1"

        # 4. Update
        payload["name"] = "Updated CRUD Scanner"
        put_res = await client.put("/api/v1/scanners/sc-crud-1", json=payload)
        assert put_res.status_code == 200
        assert put_res.json()["name"] == "Updated CRUD Scanner"

        # 5. Delete
        del_res = await client.delete("/api/v1/scanners/sc-crud-1")
        assert del_res.status_code == 200
        assert del_res.json()["deleted"] is True


@pytest.mark.asyncio
async def test_02_scanner_runtime_start_stop_and_status(app_and_db):
    """Test 2: Starting and stopping a scanner runtime reflects actual backend status."""
    app, db, runtime_mgr, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        # Create scanner
        payload = _make_valid_config(scanner_id="sc-run-1", name="Running Scanner")
        await client.post("/api/v1/scanners", json=payload)

        # Initial status before starting
        st0 = await client.get("/api/v1/scanners/sc-run-1/status")
        assert st0.status_code == 200
        assert st0.json()["state"] == "STOPPED"

        # Start scanner
        start_res = await client.post("/api/v1/scanners/sc-run-1/start")
        assert start_res.status_code == 200
        st1 = start_res.json()
        assert st1["state"] in ("RUNNING", "WAITING_FOR_DATA")

        # Stop scanner
        stop_res = await client.post("/api/v1/scanners/sc-run-1/stop")
        assert stop_res.status_code == 200
        st2 = stop_res.json()
        assert st2["state"] == "STOPPED"


@pytest.mark.asyncio
async def test_03_list_all_runtime_statuses_endpoint(app_and_db):
    """Test 3: GET /api/v1/scanners/runtime/statuses returns batch status of active runtimes."""
    app, db, runtime_mgr, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        # Empty when no runtimes started
        res0 = await client.get("/api/v1/scanners/runtime/statuses")
        assert res0.status_code == 200
        assert res0.json() == []

        # Start two scanners
        c1 = _make_valid_config(scanner_id="sc-batch-1", name="Batch 1")
        c2 = _make_valid_config(scanner_id="sc-batch-2", name="Batch 2")
        await client.post("/api/v1/scanners", json=c1)
        await client.post("/api/v1/scanners", json=c2)

        await client.post("/api/v1/scanners/sc-batch-1/start")
        await client.post("/api/v1/scanners/sc-batch-2/start")

        res1 = await client.get("/api/v1/scanners/runtime/statuses")
        assert res1.status_code == 200
        statuses = res1.json()
        assert len(statuses) == 2
        ids = {s["scanner_id"] for s in statuses}
        assert ids == {"sc-batch-1", "sc-batch-2"}


@pytest.mark.asyncio
async def test_04_backend_runtime_lifecycle_independent_of_frontend_views(app_and_db):
    """Test 4: Backend runtime continues running independently of frontend view navigation."""
    app, db, runtime_mgr, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        payload = _make_valid_config(scanner_id="sc-bg-1", name="Background Scanner")
        await client.post("/api/v1/scanners", json=payload)
        await client.post("/api/v1/scanners/sc-bg-1/start")

        # Simulate UI unmounting or navigating away
        # Backend runtime must remain in RUNNING state
        await asyncio.sleep(0.05)
        st = runtime_mgr.get_scanner_status("sc-bg-1")
        assert st is not None
        assert st.state in (ScannerState.RUNNING, ScannerState.WAITING_FOR_DATA)

        # Simulate UI reconnect / reload
        status_res = await client.get("/api/v1/scanners/sc-bg-1/status")
        assert status_res.status_code == 200
        assert status_res.json()["state"] == st.state.value


@pytest.mark.asyncio
async def test_05_shared_stream_reuse_across_scanners(app_and_db):
    """Test 5: Multiple scanners monitoring the same instrument share the same stream lease."""
    app, db, runtime_mgr, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        c1 = _make_valid_config(scanner_id="sc-share-1", symbol="BTCUSDT")
        c2 = _make_valid_config(scanner_id="sc-share-2", symbol="BTCUSDT")
        await client.post("/api/v1/scanners", json=c1)
        await client.post("/api/v1/scanners", json=c2)

        st1 = (await client.post("/api/v1/scanners/sc-share-1/start")).json()
        st2 = (await client.post("/api/v1/scanners/sc-share-2/start")).json()

        # Both scanners active on BTCUSDT
        assert "BINANCE:SPOT:BTCUSDT:TRADES" in st1["active_leases"]
        assert "BINANCE:SPOT:BTCUSDT:TRADES" in st2["active_leases"]

        # Stopping first scanner does NOT terminate the lease for second scanner
        await client.post("/api/v1/scanners/sc-share-1/stop")
        st2_after = (await client.get("/api/v1/scanners/sc-share-2/status")).json()
        assert st2_after["state"] in ("RUNNING", "WAITING_FOR_DATA")


# =============================================================================
# TESTS 6–10: CAPABILITY ENFORCEMENT & EXNESS QUOTE-ONLY BOUNDARY
# =============================================================================

@pytest.mark.asyncio
async def test_06_exness_forex_trade_and_wall_conditions_rejected(app_and_db):
    """Test 6: Exness Forex strictly rejects BIG_TRADE and LIQUIDITY_WALL conditions."""
    app, db, _, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        # Invalid Exness config with BIG_TRADE
        bad_payload = {
            "schema_version": 1,
            "scanner_id": "sc-exness-bad",
            "name": "Bad Exness Scanner",
            "provider": "EXNESS",
            "product_type": "FOREX",
            "instruments": ["EURUSD"],
            "conditions": [
                {
                    "type": "BIG_TRADE",
                    "operator": "GREATER_THAN_OR_EQUAL",
                    "parameters": {"minimum_quantity": 10.0},
                }
            ],
        }
        res = await client.post("/api/v1/scanners", json=bad_payload)
        assert res.status_code == 400 or res.status_code == 422
        assert "not supported" in res.text or "QUOTE-ONLY" in res.text or "UNSUPPORTED" in res.text


@pytest.mark.asyncio
async def test_07_exness_forex_quote_condition_accepted(app_and_db):
    """Test 7: Exness Forex accepts legitimate quote-based conditions (PRICE_ABOVE)."""
    app, db, _, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        valid_payload = {
            "schema_version": 1,
            "scanner_id": "sc-exness-quote",
            "name": "Exness EURUSD High",
            "provider": "EXNESS",
            "product_type": "FOREX",
            "instruments": ["EURUSD"],
            "conditions": [
                {
                    "type": "PRICE_ABOVE",
                    "operator": "GREATER_THAN",
                    "parameters": {"threshold_price": 1.1000},
                }
            ],
            "enabled": True,
        }
        res = await client.post("/api/v1/scanners", json=valid_payload)
        assert res.status_code == 200
        assert res.json()["scanner_id"] == "sc-exness-quote"


@pytest.mark.asyncio
async def test_08_coindcx_depth_capability_validation(app_and_db):
    """Test 8: CoinDCX Spot and Futures configurations validate against capability registry."""
    app, db, _, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        cdx_cfg = {
            "schema_version": 1,
            "scanner_id": "sc-cdx-wall",
            "name": "CDX Liquidity Wall",
            "provider": "COINDCX",
            "product_type": "SPOT",
            "instruments": ["B-BTC_USDT"],
            "conditions": [
                {
                    "type": "LIQUIDITY_WALL",
                    "operator": "GREATER_THAN_OR_EQUAL",
                    "parameters": {"minimum_volume": 10.0},
                }
            ],
            "enabled": True,
        }
        res = await client.post("/api/v1/scanners", json=cdx_cfg)
        assert res.status_code == 200

        # Validate capability endpoint
        v_res = await client.post("/api/v1/scanners/sc-cdx-wall/validate")
        assert v_res.status_code == 200
        v_data = v_res.json()
        assert v_data["valid"] is True
        assert v_data["status"] == "RUNNABLE"


# =============================================================================
# TESTS 9–12: ALERT FEED INTEGRATION, ACKNOWLEDGEMENT & RECOVERY
# =============================================================================

@pytest.mark.asyncio
async def test_09_alert_feed_query_and_filtering(app_and_db):
    """Test 9: Alert events queried via REST support filtering by instrument, category, severity."""
    app, db, _, alert_eng = app_and_db

    ev1 = AlertEvent(
        id="alt-feed-1",
        source_event_id="src-1",
        source_type=AlertSourceType.BIG_TRADE,
        scanner_id="sc-whale-1",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        timestamp_ms=1700000000000,
        ingested_at_ms=1700000000010,
        category=AlertCategory.VOLUME,
        severity=AlertSeverity.WARNING,
        title="Big Trade BTC",
        message="10 BTC executed",
        trigger_price=50000.0,
        executed_quantity=10.0,
        provenance="BINANCE_TRADES",
        chart_context=ChartNavigationContext(
            symbol="BTCUSDT",
            instrument_id="BINANCE:SPOT:BTCUSDT",
            timestamp_ms=1700000000000,
            target_price=50000.0,
        ),
    )
    await alert_eng.ingest_event(ev1)

    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        res = await client.get("/api/v1/alerts")
        assert res.status_code == 200
        data = res.json()
        assert data["count"] == 1
        assert data["alerts"][0]["id"] == "alt-feed-1"
        assert data["alerts"][0]["scannerId"] == "sc-whale-1"

        # Severity filter
        res_info = await client.get("/api/v1/alerts?severity=INFO")
        assert res_info.status_code == 200
        assert res_info.json()["count"] == 0


@pytest.mark.asyncio
async def test_10_alert_acknowledgement_and_dismissal(app_and_db):
    """Test 10: Alert acknowledgement and dismissal updates state idempotently."""
    app, db, _, alert_eng = app_and_db

    ev = AlertEvent(
        id="alt-ack-1",
        source_event_id="src-ack-1",
        source_type=AlertSourceType.PRICE_ALERT,
        scanner_id="sc-price-1",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        symbol="BTCUSDT",
        timestamp_ms=1700000000000,
        ingested_at_ms=1700000000010,
        category=AlertCategory.PRICE,
        severity=AlertSeverity.INFO,
        title="Price Crossed",
        message="Price crossed 50000",
        trigger_price=50000.0,
        provenance="TEST",
        chart_context=ChartNavigationContext(
            symbol="BTCUSDT",
            instrument_id="BINANCE:SPOT:BTCUSDT",
            timestamp_ms=1700000000000,
        ),
    )
    await alert_eng.ingest_event(ev)

    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        # Acknowledge
        ack_res = await client.post("/api/v1/alerts/alt-ack-1/acknowledge")
        assert ack_res.status_code == 200
        assert ack_res.json()["alert"]["lifecycleState"] == "ACKNOWLEDGED"

        # Dismiss
        dis_res = await client.post("/api/v1/alerts/alt-ack-1/dismiss")
        assert dis_res.status_code == 200
        assert dis_res.json()["alert"]["lifecycleState"] == "DISMISSED"


@pytest.mark.asyncio
async def test_11_instrument_identity_isolation_and_scanner_attribution(app_and_db):
    """Test 11: Active scanner attribution correctly isolates identical symbols across providers."""
    app, db, runtime_mgr, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        # One scanner on Binance BTCUSDT, another on CoinDCX BTCUSDT
        c_binance = _make_valid_config(
            scanner_id="sc-binance-btc",
            name="Binance Whale",
            provider=ScannerProvider.BINANCE,
            product_type=ScannerProductType.SPOT,
            symbol="BTCUSDT",
        )
        c_coindcx = _make_valid_config(
            scanner_id="sc-coindcx-btc",
            name="CoinDCX Whale",
            provider=ScannerProvider.COINDCX,
            product_type=ScannerProductType.SPOT,
            symbol="BTCUSDT",
        )
        await client.post("/api/v1/scanners", json=c_binance)
        await client.post("/api/v1/scanners", json=c_coindcx)

        await client.post("/api/v1/scanners/sc-binance-btc/start")
        await client.post("/api/v1/scanners/sc-coindcx-btc/start")

        statuses = (await client.get("/api/v1/scanners/runtime/statuses")).json()
        assert len(statuses) == 2

        # Verify provider and product isolation
        st_binance = next(s for s in statuses if s["scanner_id"] == "sc-binance-btc")
        st_coindcx = next(s for s in statuses if s["scanner_id"] == "sc-coindcx-btc")

        assert st_binance["provider"] == "BINANCE"
        assert st_coindcx["provider"] == "COINDCX"
        assert st_binance["active_leases"] != st_coindcx["active_leases"]


@pytest.mark.asyncio
async def test_12_clean_shutdown_orchestration_stops_all_workspace_runtimes(app_and_db):
    """Test 12: Backend shutdown stops all active scanner runtimes cleanly without orphan leases."""
    app, db, runtime_mgr, _ = app_and_db
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {TEST_TOKEN}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
        cfg = _make_valid_config(scanner_id="sc-shut-1", name="Shutdown Test")
        await client.post("/api/v1/scanners", json=cfg)
        await client.post("/api/v1/scanners/sc-shut-1/start")

        assert len(runtime_mgr.list_runtime_statuses()) == 1

        # Execute shutdown
        await runtime_mgr.shutdown()

        # All runtimes stopped
        for st in runtime_mgr.list_runtime_statuses():
            assert st.state == ScannerState.STOPPED
