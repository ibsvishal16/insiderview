"""Deterministic Pytest Suite for Phase 4.1 Exness Forex Provider Architecture."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient
import httpx
import pytest
from pydantic import SecretStr, ValidationError

from app.config import BackendSettings
from app.db import DatabaseManager
from app.market_data import BoundedMarketCache, MarketDataService
from app.market_data.exness import (
    EXNESS_FOREX_SYMBOLS,
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessAuthenticationService,
    ExnessConfig,
    ExnessDataNormalizer,
    ExnessProvider,
)
from app.server import create_app


def _make_configured_exness() -> ExnessConfig:
    return ExnessConfig(
        enabled=True,
        environment="demo",
        account_id="123456789",
        api_key=SecretStr("ex_test_api_key_sensitive_999"),
        api_secret=SecretStr("ex_test_api_secret_sensitive_888"),
        rest_base_url="https://api.exness.invalid",
        ws_url="wss://ws.exness.invalid/stream",
        symbol_suffix="m",
    )


def test_exness_config_security_masking_and_url_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify env loading, TLS enforcement, and zero secret exposure in diagnostics."""
    monkeypatch.setenv("INSIDERVIEW_EXNESS_ACCOUNT_ID", "987654321")
    monkeypatch.setenv("INSIDERVIEW_EXNESS_API_KEY", "secret-key-alpha")
    monkeypatch.setenv("INSIDERVIEW_EXNESS_API_SECRET", "secret-hmac-beta")
    cfg = ExnessConfig()
    assert cfg.has_credentials() is True
    assert cfg.has_official_endpoints() is False
    assert cfg.is_ready_for_live() is False
    assert "INSIDERVIEW_EXNESS_REST_BASE_URL" in cfg.missing_requirements()
    assert "INSIDERVIEW_EXNESS_WS_URL" in cfg.missing_requirements()

    safe_json = json.dumps(cfg.to_safe_dict())
    assert "secret-key-alpha" not in safe_json
    assert "secret-hmac-beta" not in safe_json
    assert "987654321" not in safe_json
    assert cfg.to_safe_dict()["accountIdMasked"] == "*****4321"
    assert "secret-key-alpha" not in repr(cfg)
    assert "secret-hmac-beta" not in repr(cfg)

    with pytest.raises(ValidationError):
        ExnessConfig(rest_base_url="http://api.exness.com")
    with pytest.raises(ValidationError):
        ExnessConfig(ws_url="ws://ws.exness.com")

    local_cfg = ExnessConfig(
        rest_base_url="http://127.0.0.1:9001/",
        ws_url="ws://localhost:9002/ws",
    )
    assert local_cfg.rest_base_url == "http://127.0.0.1:9001"
    assert local_cfg.has_official_endpoints() is True


@pytest.mark.asyncio
async def test_exness_auth_missing_rejected_and_signed_lifecycle() -> None:
    """Verify explicit auth states for missing credentials, HTTP 401 rejections, and valid HMAC auth."""
    unconfigured_auth = ExnessAuthenticationService(ExnessConfig())
    st_unconf = await unconfigured_auth.authenticate()
    assert st_unconf.state == "UNCONFIGURED"
    assert "INSIDERVIEW_EXNESS_API_KEY" in st_unconf.missingRequirements

    no_url_auth = ExnessAuthenticationService(
        ExnessConfig(
            account_id="100200300",
            api_key=SecretStr("k"),
            api_secret=SecretStr("s"),
        )
    )
    st_nourl = await no_url_auth.authenticate()
    assert st_nourl.state == "ENDPOINT_UNSPECIFIED"

    cfg = _make_configured_exness()

    def reject_handler(request: httpx.Request) -> httpx.Response:
        assert "X-API-KEY" in request.headers
        assert "X-API-SIGNATURE" in request.headers
        assert "X-API-TIMESTAMP" in request.headers
        return httpx.Response(401, json={"error": "invalid credentials"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(reject_handler)) as client:
        rejected = await ExnessAuthenticationService(cfg).authenticate(http_client=client)
        assert rejected.state == "AUTH_FAILED"
        assert rejected.lastError == "Exness authentication rejected (HTTP 401)"
        assert "ex_test_api_secret_sensitive_888" not in (rejected.lastError or "")

    def ok_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"access_token": "tok_demo_123", "expires_in": 1800})

    async with httpx.AsyncClient(transport=httpx.MockTransport(ok_handler)) as client:
        svc = ExnessAuthenticationService(cfg)
        ok = await svc.authenticate(http_client=client)
        assert ok.state == "AUTHENTICATED"
        assert ok.tokenExpiresAt is not None
        signed = svc.build_signed_headers(method="GET", path="/candles", timestamp_sec=1700000000)
        assert signed["Authorization"] == "Bearer tok_demo_123"
        assert signed["X-API-TIMESTAMP"] == "1700000000"


def test_exness_symbol_identity_and_quote_normalization() -> None:
    """Verify all 20 Forex symbols, composite IDs, bid/ask ticks, and non-trade/non-volume separation."""
    assert len(EXNESS_FOREX_SYMBOLS) == 20
    assert ExnessDataNormalizer.to_composite_id("EUR/USD") == "EXNESS:FOREX:EURUSD"
    assert ExnessDataNormalizer.to_composite_id("eurusdm") == "EXNESS:FOREX:EURUSD"
    assert ExnessDataNormalizer.to_composite_id("XAU_USD.pro") == "EXNESS:FOREX:XAUUSD"
    assert ExnessDataNormalizer.to_composite_id("EXNESS:FOREX:GBPJPY") == "EXNESS:FOREX:GBPJPY"

    # Supports both epoch seconds and epoch ms without altering UTC boundary semantics
    q_sec = ExnessDataNormalizer.normalize_quote_tick(
        {
            "symbol": "EURUSDm",
            "bid": 1.08420,
            "ask": 1.08436,
            "timestamp": 1704067205,
        }
    )
    assert q_sec.instrument_id == "EXNESS:FOREX:EURUSD"
    assert q_sec.provider_symbol == "EURUSDm"
    assert q_sec.quote_type == "QUOTE_TICK"
    assert q_sec.timestamp_ms == 1704067205000
    assert pytest.approx(q_sec.mid, rel=1e-9) == 1.08428
    assert pytest.approx(q_sec.spread, rel=1e-9) == 0.00016
    assert q_sec.volume is None  # Never fabricated

    with pytest.raises(ValueError, match="Crossed Forex quote"):
        ExnessDataNormalizer.normalize_quote_tick(
            {"symbol": "EURUSD", "bid": 1.0850, "ask": 1.0840, "timestamp_ms": 1704067205000}
        )

    with pytest.raises(ValueError):
        ExnessDataNormalizer.normalize_quote_tick(
            {"symbol": "EURUSD", "bid": -1.0, "ask": 1.0, "timestamp_ms": 1704067205000}
        )


@pytest.mark.asyncio
async def test_exness_discovery_historical_candles_and_live_quote_isolation() -> None:
    """Verify unconfigured fail-closed behavior plus full mocked discovery/candle/live-quote pipeline."""
    # 1. Unconfigured provider never fabricates candles or connects live streams
    unconf = ExnessProvider(ExnessConfig())
    sub_unconf = await unconf.live_market_data.subscribe(
        instrument_id="EXNESS:FOREX:EURUSD",
        timeframe="1m",
    )
    assert sub_unconf["status"] == "AUTH_REQUIRED"
    assert sub_unconf["streamState"] == "DISCONNECTED"
    assert sub_unconf["errorCode"] == "EXNESS_CREDENTIALS_REQUIRED"

    hist_unconf = await unconf.historical_candles.retrieve_candles(
        instrument_id="EXNESS:FOREX:EURUSD",
        symbol="EURUSD",
        timeframe="1h",
    )
    assert hist_unconf["bars"] == []
    assert hist_unconf["errorCode"] == "EXNESS_CREDENTIALS_REQUIRED"
    assert hist_unconf["coverage"].volumeUnit == EXNESS_VOLUME_UNAVAILABLE_UNIT

    fallback_catalog = unconf.discovery.list_catalog_fallback()
    assert len(fallback_catalog) == 20
    assert all(item.id.startswith("EXNESS:FOREX:") for item in fallback_catalog)

    # 2. Mocked configured REST pipeline (Auth -> Discovery -> Candles with gap detection)
    def api_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/auth/token":
            return httpx.Response(200, json={"access_token": "tok_live_sim", "expires_in": 3600})
        if request.url.path == "/instruments":
            return httpx.Response(
                200,
                json={
                    "instruments": [
                        {"symbol": "EURUSDm", "digits": 5, "pipSize": 0.0001, "active": True},
                        {"symbol": "XAUUSDm", "digits": 2, "pipSize": 0.01, "active": True},
                    ]
                },
            )
        if request.url.path == "/candles" or "/candles" in request.url.path:
            # Include a 1-hour missing bucket between 1704067200000 and 1704074400000
            return httpx.Response(
                200,
                json={
                    "candles": [
                        {
                            "timestamp": 1704067200,
                            "open": 1.1010,
                            "high": 1.1045,
                            "low": 1.1005,
                            "close": 1.1030,
                        },
                        {
                            "timestamp": 1704074400000,
                            "open": 1.1030,
                            "high": 1.1060,
                            "low": 1.1025,
                            "close": 1.1050,
                        },
                    ]
                },
            )
        return httpx.Response(404)

    provider = ExnessProvider(_make_configured_exness())
    async with httpx.AsyncClient(transport=httpx.MockTransport(api_handler)) as client:
        disc = await provider.discover_instruments(http_client=client)
        assert disc["status"] == "OK"
        assert [i.id for i in disc["instruments"]] == [
            "EXNESS:FOREX:EURUSD",
            "EXNESS:FOREX:XAUUSD",
        ]
        assert disc["instruments"][0].provider_symbol == "EURUSDm"

        candle_res = await provider.historical_candles.retrieve_candles(
            instrument_id="EXNESS:FOREX:EURUSD",
            symbol="EURUSD",
            provider_symbol="EURUSDm",
            timeframe="1h",
            http_client=client,
        )
        bars = candle_res["bars"]
        assert len(bars) == 2
        assert bars[0].open_time_ms == 1704067200000
        assert bars[0].executed_volume is None
        assert bars[0].volume_available is False
        assert candle_res["coverage"].volumeUnit == EXNESS_VOLUME_UNAVAILABLE_UNIT
        assert len(candle_res["gaps"]) == 1
        assert candle_res["gaps"][0].gap_start_ms == 1704070800000

        # 3. Live quote ticks isolate from CoinDCX trade processor and form mid candles cleanly
        sub_ok = await provider.live_market_data.subscribe(
            instrument_id="EXNESS:FOREX:EURUSD",
            timeframe="1m",
        )
        assert sub_ok["status"] == "READY_PENDING_TRANSPORT"

        emitted: list[dict[str, object]] = []

        async def _capture(bar: dict[str, object]) -> None:
            emitted.append(bar)

        provider.live_market_data.on_candle_callback = _capture
        await provider.live_market_data.process_raw_quote(
            {"symbol": "EURUSDm", "bid": 1.1000, "ask": 1.1004, "timestamp_ms": 1704067205000}
        )
        await provider.live_market_data.process_raw_quote(
            {"symbol": "EURUSDm", "bid": 1.1010, "ask": 1.1014, "timestamp_ms": 1704067265000}
        )
        assert provider.live_market_data.get_status().quoteCount == 2
        assert len(emitted) == 3  # opening 1m bar -> rollover finalized bar -> new 1m bar
        assert emitted[0]["open"] == pytest.approx(1.1002)
        assert emitted[1]["isComplete"] is True
        assert emitted[1]["volumeAvailable"] is False
        assert emitted[2]["openTimeMs"] == 1704067260000


@pytest.mark.asyncio
async def test_market_service_and_fastapi_routing_preserve_coindcx_isolation(tmp_path: Path) -> None:
    """Verify MarketDataService + FastAPI routes report Exness cleanly without touching CoinDCX."""
    settings = BackendSettings(
        host="127.0.0.1",
        port=54322,
        session_token="exness-audit-session-token-xyz123456",
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )
    app = create_app(settings)
    headers = {"Authorization": f"Bearer {settings.session_token}"}

    with TestClient(app) as client:
        status_resp = client.get("/api/v1/providers/status", headers=headers)
        assert status_resp.status_code == 200
        data = status_resp.json()
        assert "exness" in data
        assert data["exness"]["provider"] == "EXNESS_API"
        assert data["exness"]["mt5FallbackUsed"] is False
        assert data["exness"]["mode"] == "OFFLINE_CATALOG_BLOCKED"
        assert "FOREX" in data["capabilityMatrix"]
        # CoinDCX Spot & Futures structures remain untouched
        assert "SPOT" in data["capabilityMatrix"]
        assert "FUTURES" in data["capabilityMatrix"]
        assert "spot" in data["streamStatus"]
        assert "futures" in data["streamStatus"]
        assert "exness" in data["streamStatus"]

        candles_resp = client.get(
            "/api/v1/candles",
            params={
                "instrumentId": "EXNESS:FOREX:EURUSD",
                "timeframe": "1h",
                "autoBackfill": "true",
            },
            headers=headers,
        )
        assert candles_resp.status_code == 200
        candles_payload = candles_resp.json()
        assert candles_payload["count"] == 0
        assert candles_payload["candles"] == []
        assert candles_payload["errorCode"] == "EXNESS_CREDENTIALS_REQUIRED"
        assert candles_payload["coverage"]["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT

        sub_resp = client.post(
            "/api/v1/stream/subscribe",
            json={"instrumentId": "EXNESS:FOREX:EURUSD", "timeframe": "1m"},
            headers=headers,
        )
        assert sub_resp.status_code == 200
        sub_payload = sub_resp.json()
        assert sub_payload["status"] == "AUTH_REQUIRED"
        assert sub_payload["streamState"] == "DISCONNECTED"
        assert sub_payload["streamStatus"]["tradeStats"]["processed_count"] == 0

    # End-to-end MarketDataService persistence for EXNESS:FOREX:EURUSD using mocked transport
    db = DatabaseManager(tmp_path / "service_test.sqlite3")
    await db.initialize()
    cache = BoundedMarketCache()

    def svc_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/auth/token":
            return httpx.Response(200, json={"access_token": "svc_tok", "expires_in": 3600})
        if request.url.path == "/candles" or "/candles" in request.url.path:
            return httpx.Response(
                200,
                json={
                    "candles": [
                        {
                            "openTimeMs": 1704067200000,
                            "open": 1.0950,
                            "high": 1.0980,
                            "low": 1.0940,
                            "close": 1.0972,
                        }
                    ]
                },
            )
        return httpx.Response(404)

    service = MarketDataService(exness_provider=ExnessProvider(_make_configured_exness()))
    try:
        async with httpx.AsyncClient(transport=httpx.MockTransport(svc_handler)) as http_client:
            res = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="EXNESS:FOREX:EURUSD",
                timeframe="1h",
                auto_backfill=True,
                force_refresh=True,
                http_client=http_client,
            )
            assert res["count"] == 1
            assert res["candles"][0]["instrumentId"] == "EXNESS:FOREX:EURUSD"
            assert res["candles"][0]["close"] == pytest.approx(1.0972)
            assert res["coverage"]["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT
    finally:
        await service.stop_live_streams()
        await db.close()


@pytest.mark.asyncio
async def test_exness_config_endpoints_and_persistence(tmp_path: Path) -> None:
    """Verify Exness configuration CRUD, secret masking, and SQLite persistence."""
    test_db_path = tmp_path / "exness_config_test.db"
    settings = BackendSettings(
        db_path=test_db_path,
        logs_dir=tmp_path / "logs",
        session_token="test-exness-config-token",
    )
    app = create_app(settings)
    headers = {"Authorization": f"Bearer {settings.session_token}"}

    with TestClient(app) as client:
        # 1. Initial config is unconfigured
        res_init = client.get("/api/v1/providers/exness/config", headers=headers)
        assert res_init.status_code == 200
        data_init = res_init.json()
        assert data_init["isReady"] is False
        assert data_init["hasApiKey"] is False

        # 2. Save Exness configuration
        payload = {
            "accountId": "88776655",
            "apiKey": "exness_live_key_xyz12345",
            "apiSecret": "exness_live_secret_sec98765",
            "restBaseUrl": "https://api.exness.com",
            "wsUrl": "wss://stream.exness.com",
            "environment": "real",
            "symbolSuffix": "m",
        }
        res_save = client.post("/api/v1/providers/exness/config", json=payload, headers=headers)
        assert res_save.status_code == 200
        data_saved = res_save.json()
        assert data_saved["isReady"] is True
        assert data_saved["accountId"] == "88776655"
        assert data_saved["hasApiKey"] is True
        assert data_saved["hasApiSecret"] is True
        assert data_saved["maskedApiKey"] == "****2345"
        assert data_saved["maskedApiSecret"] == "****8765"
        assert data_saved["restBaseUrl"] == "https://api.exness.com"
        assert data_saved["wsUrl"] == "wss://stream.exness.com"

        # 3. GET reflects masked secrets without leaking raw values
        res_get = client.get("/api/v1/providers/exness/config", headers=headers)
        assert res_get.status_code == 200
        data_get = res_get.json()
        assert data_get["maskedApiKey"] == "****2345"
        assert "exness_live_key_xyz12345" not in json.dumps(data_get)

        # SEC-02A: Verify SQLite settings table NEVER contains plaintext api_key or api_secret
        db_mgr: DatabaseManager = app.state.db
        stored_setting = await db_mgr.get_setting("exness_config")
        assert stored_setting is not None
        assert "api_key" not in stored_setting["value"]
        assert "api_secret" not in stored_setting["value"]
        assert stored_setting["value"]["account_id"] == "88776655"

        # SEC-02A: Verify legacy plaintext migration & purge endpoint
        # Inject legacy row into SQLite to simulate upgrade from old version
        legacy_payload = {
            "account_id": "88776655",
            "api_key": "legacy_plaintext_key",
            "api_secret": "legacy_plaintext_secret",
            "rest_base_url": "https://api.exness.com",
            "ws_url": "wss://stream.exness.com",
            "enabled": True,
        }
        await db_mgr.upsert_setting("exness_config", legacy_payload, "provider")
        mig_resp = client.get("/api/v1/providers/exness/legacy-migration", headers=headers)
        assert mig_resp.status_code == 200
        mig_data = mig_resp.json()
        assert mig_data["has_legacy"] is True
        assert mig_data["api_key"] == "legacy_plaintext_key"

        # Purge plaintext from SQLite
        purge_resp = client.post("/api/v1/providers/exness/purge-plaintext-from-db", headers=headers)
        assert purge_resp.status_code == 200
        after_purge = await db_mgr.get_setting("exness_config")
        assert after_purge is not None
        assert "api_key" not in after_purge["value"]
        assert "api_secret" not in after_purge["value"]
        assert after_purge["value"]["account_id"] == "88776655"

        # SEC-02A: Verify runtime credentials injection into memory only
        inject_resp = client.post(
            "/api/v1/providers/exness/runtime-credentials",
            json={"apiKey": "runtime_key_xyz", "apiSecret": "runtime_sec_123"},
            headers=headers,
        )
        assert inject_resp.status_code == 200
        active_view = client.get("/api/v1/providers/exness/config", headers=headers).json()
        assert active_view["maskedApiKey"] == "****_xyz"
        # Confirm SQLite still has no keys
        setting_check = await db_mgr.get_setting("exness_config")
        assert "api_key" not in setting_check["value"]

        # 4. Disconnect and wipe
        res_disc = client.post("/api/v1/providers/exness/disconnect", headers=headers)
        assert res_disc.status_code == 200
        data_disc = res_disc.json()
        assert data_disc["hasApiKey"] is False
        assert data_disc["isReady"] is False


@pytest.mark.asyncio
async def test_exness_live_symbol_switch_persists_ws_connection() -> None:
    """Verify switching instruments dynamically sends unsubscribe/subscribe without dropping the WebSocket connection."""
    provider = ExnessProvider(_make_configured_exness())
    provider.auth_service._state = "AUTHENTICATED"
    live = provider.live_market_data

    # Mock active WebSocket transport
    mock_ws = AsyncMock()
    live._ws = mock_ws
    live._state = "CONNECTED"
    live._is_running = True
    live._ensure_ws_running = lambda: None

    # 1. Subscribe EURUSD
    res1 = await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")
    assert res1["status"] == "READY_PENDING_TRANSPORT"
    assert res1["streamState"] == "CONNECTED"
    assert "EXNESS:FOREX:EURUSD" in live._active_subscriptions

    # Verify initial subscribe command sent over socket
    assert mock_ws.send.call_count == 1
    sent_sub1 = json.loads(mock_ws.send.call_args_list[0][0][0])
    assert sent_sub1["subscribe"]["instruments"] == ["EURUSDm"]

    # 2. Switch symbol: Unsubscribe EURUSD
    await live.unsubscribe("EXNESS:FOREX:EURUSD")

    # Connection MUST remain CONNECTED (not dropped to DISCONNECTED)
    assert live._state == "CONNECTED"
    assert live.get_status().state == "CONNECTED"
    assert "EXNESS:FOREX:EURUSD" not in live._active_subscriptions
    assert mock_ws.send.call_count == 2
    sent_unsub = json.loads(mock_ws.send.call_args_list[1][0][0])
    assert sent_unsub["unsubscribe"]["instruments"] == ["EURUSDm"]

    # 3. Subscribe GBPUSD
    res2 = await live.subscribe(instrument_id="EXNESS:FOREX:GBPUSD", timeframe="1m")
    assert res2["status"] == "READY_PENDING_TRANSPORT"
    assert res2["streamState"] == "CONNECTED"
    assert "EXNESS:FOREX:GBPUSD" in live._active_subscriptions

    # Verify dynamic subscribe command sent over the existing open socket
    assert mock_ws.send.call_count == 3
    sent_sub2 = json.loads(mock_ws.send.call_args_list[2][0][0])
    assert sent_sub2["subscribe"]["instruments"] == ["GBPUSDm"]
    assert live._state == "CONNECTED"

    # 4. Stop provider explicitly disconnects cleanly
    await live.stop()
    assert live._state == "DISCONNECTED"
    assert live._is_running is False
    assert mock_ws.close.await_count == 1

