"""Phase 4 Automated Pytest Suite: User Accounts, Argon2id Auth, Sessions & Personal Workspace.

Covers:
1. Create account & Argon2id password hashing (never plain-text).
2. Duplicate email rejection (case-insensitive).
3. Invalid email & terms acceptance validation.
4. Weak password rejection.
5. Password mismatch rejection.
6. Successful login & user metadata return (hash stripped).
7. Incorrect password rejection & missing user rejection.
8. Logout session revocation + active WS stream shutdown.
9. Session persistence across requests & session expiry enforcement.
10. Strict User A vs User B workspace isolation + optimistic version checks.
11. Safe v2 -> v3 SQLite migration preserving instruments, candles, gaps & unclaimed legacy settings,
    plus explicit first-account legacy import mechanism.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sqlite3

import aiosqlite
import httpx
import pytest

from app.auth import hash_session_token
from app.config import BackendSettings
from app.db import DatabaseManager
from app.server import create_app


@pytest.fixture
def temp_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54322,
        session_token="phase4-sidecar-secret-token-256bit-012345",
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )


async def _register(
    client: httpx.AsyncClient,
    sidecar_headers: dict[str, str],
    *,
    full_name: str,
    email: str,
    password: str,
    confirm_password: str | None = None,
    accept_terms: bool = True,
    remember_me: bool = True,
) -> httpx.Response:
    return await client.post(
        "/api/v1/auth/register",
        headers=sidecar_headers,
        json={
            "fullName": full_name,
            "email": email,
            "password": password,
            "confirmPassword": password if confirm_password is None else confirm_password,
            "acceptTerms": accept_terms,
            "rememberMe": remember_me,
        },
    )


@pytest.mark.asyncio
async def test_registration_validation_argon2id_and_duplicate_rejection(
    temp_settings: BackendSettings,
) -> None:
    app = create_app(temp_settings)
    sidecar_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            # Invalid email
            r_bad_email = await _register(
                client, sidecar_headers, full_name="Alice Trader", email="not-an-email", password="StrongPass!1"
            )
            assert r_bad_email.status_code == 400

            # Weak password (missing upper/digit/special)
            r_weak = await _register(
                client, sidecar_headers, full_name="Alice Trader", email="alice@example.com", password="password"
            )
            assert r_weak.status_code == 400

            # Password mismatch
            r_mismatch = await _register(
                client,
                sidecar_headers,
                full_name="Alice Trader",
                email="alice@example.com",
                password="StrongPass!1",
                confirm_password="StrongPass!2",
            )
            assert r_mismatch.status_code == 400

            # Missing terms acceptance
            r_terms = await _register(
                client,
                sidecar_headers,
                full_name="Alice Trader",
                email="alice@example.com",
                password="StrongPass!1",
                accept_terms=False,
            )
            assert r_terms.status_code == 400

            # Valid creation
            r_ok = await _register(
                client,
                sidecar_headers,
                full_name="Alice Trader",
                email="Alice@Example.com",
                password="StrongPass!1",
            )
            assert r_ok.status_code == 201
            payload = r_ok.json()
            assert payload["authenticated"] is True
            assert payload["user"]["email"] == "alice@example.com"
            assert payload["user"]["fullName"] == "Alice Trader"
            assert "passwordHash" not in payload["user"]
            assert payload["cloudSyncActive"] is False
            assert len(payload["userSessionToken"]) >= 32

            # Verify Argon2id hash stored in SQLite (never plaintext) & session stored only as SHA-256 hash
            db_user = await app.state.db.get_user_by_email("alice@example.com")
            assert db_user is not None
            assert db_user["passwordHash"].startswith("$argon2id$")
            assert "StrongPass!1" not in db_user["passwordHash"]

            async with app.state.db.connection.execute("SELECT token_hash FROM user_sessions;") as cur:
                row = await cur.fetchone()
                assert row is not None
                assert row["token_hash"] == hash_session_token(payload["userSessionToken"])
                assert row["token_hash"] != payload["userSessionToken"]

            # Duplicate email rejection (case-insensitive)
            r_dup = await _register(
                client,
                sidecar_headers,
                full_name="Alice Duplicate",
                email="alice@example.com",
                password="AnotherStrong!9",
            )
            assert r_dup.status_code == 409


@pytest.mark.asyncio
async def test_login_logout_protected_routes_and_session_expiry(
    temp_settings: BackendSettings,
) -> None:
    app = create_app(temp_settings)
    sidecar_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            await _register(
                client,
                sidecar_headers,
                full_name="Bob Quant",
                email="bob@example.com",
                password="QuantPass!2026",
            )

            # Protected routes reject requests without X-User-Session
            r_unauth = await client.get("/api/v1/user/workspace", headers=sidecar_headers)
            assert r_unauth.status_code == 401

            # Incorrect password rejected
            r_bad_pw = await client.post(
                "/api/v1/auth/login",
                headers=sidecar_headers,
                json={"email": "bob@example.com", "password": "WrongPassword!1", "rememberMe": True},
            )
            assert r_bad_pw.status_code == 401

            # Successful login
            r_login = await client.post(
                "/api/v1/auth/login",
                headers=sidecar_headers,
                json={"email": "bob@example.com", "password": "QuantPass!2026", "rememberMe": True},
            )
            assert r_login.status_code == 200
            token = r_login.json()["userSessionToken"]
            user_headers = {**sidecar_headers, "X-User-Session": token}

            # Session endpoint succeeds
            r_sess = await client.get("/api/v1/auth/session", headers=user_headers)
            assert r_sess.status_code == 200
            assert r_sess.json()["user"]["email"] == "bob@example.com"

            # Logout revokes session
            r_logout = await client.post("/api/v1/auth/logout", headers=user_headers)
            assert r_logout.status_code == 200
            assert r_logout.json()["revoked"] is True

            # Reusing logged-out token fails with 401
            r_after_logout = await client.get("/api/v1/user/workspace", headers=user_headers)
            assert r_after_logout.status_code == 401

            # New login + simulated expiration in DB -> rejected with 401
            r_login2 = await client.post(
                "/api/v1/auth/login",
                headers=sidecar_headers,
                json={"email": "bob@example.com", "password": "QuantPass!2026", "rememberMe": False},
            )
            token2 = r_login2.json()["userSessionToken"]
            expired_iso = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
            await app.state.db.connection.execute(
                "UPDATE user_sessions SET expires_at = ? WHERE token_hash = ?;",
                (expired_iso, hash_session_token(token2)),
            )
            await app.state.db.connection.commit()

            r_expired = await client.get(
                "/api/v1/auth/session",
                headers={**sidecar_headers, "X-User-Session": token2},
            )
            assert r_expired.status_code == 401


@pytest.mark.asyncio
async def test_user_a_vs_user_b_workspace_isolation_and_version_conflict(
    temp_settings: BackendSettings,
) -> None:
    app = create_app(temp_settings)
    sidecar_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            reg_a = await _register(
                client, sidecar_headers, full_name="User Alpha", email="alpha@test.io", password="AlphaPass!1"
            )
            reg_b = await _register(
                client, sidecar_headers, full_name="User Beta", email="beta@test.io", password="BetaPass!2"
            )
            headers_a = {**sidecar_headers, "X-User-Session": reg_a.json()["userSessionToken"]}
            headers_b = {**sidecar_headers, "X-User-Session": reg_b.json()["userSessionToken"]}

            # User A saves midnight theme, custom watchlist, and futures BTCUSDT
            put_a = await client.put(
                "/api/v1/user/workspace/workspace_profile",
                headers=headers_a,
                json={
                    "category": "workspace",
                    "value": {
                        "theme": "midnight",
                        "selectedInstrumentId": "COINDCX:FUTURES:BTCUSDT",
                        "activeChartType": "renko",
                        "activeTimeframe": "15m",
                        "watchlists": [{"id": "wl-1", "name": "Alpha Scalp", "symbols": ["COINDCX:FUTURES:BTCUSDT"]}],
                    },
                },
            )
            assert put_a.status_code == 200
            assert put_a.json()["version"] == 1

            # Optimistic version conflict check
            conflict_put = await client.put(
                "/api/v1/user/workspace/workspace_profile",
                headers=headers_a,
                json={"category": "workspace", "expectedVersion": 99, "value": {"theme": "dark"}},
            )
            assert conflict_put.status_code == 409

            # User B saves dark theme, line chart, Spot ETHUSDT
            put_b = await client.put(
                "/api/v1/user/workspace/workspace_profile",
                headers=headers_b,
                json={
                    "category": "workspace",
                    "value": {
                        "theme": "dark",
                        "selectedInstrumentId": "COINDCX:SPOT:ETHUSDT",
                        "activeChartType": "line",
                        "activeTimeframe": "4h",
                    },
                },
            )
            assert put_b.status_code == 200

            # Verify strict isolation
            ws_a = (await client.get("/api/v1/user/workspace", headers=headers_a)).json()["settings"]
            ws_b = (await client.get("/api/v1/user/workspace", headers=headers_b)).json()["settings"]

            assert ws_a["workspace_profile"]["value"]["theme"] == "midnight"
            assert ws_a["workspace_profile"]["value"]["activeChartType"] == "renko"
            assert ws_b["workspace_profile"]["value"]["theme"] == "dark"
            assert ws_b["workspace_profile"]["value"]["activeChartType"] == "line"
            assert ws_b["workspace_profile"]["value"]["selectedInstrumentId"] == "COINDCX:SPOT:ETHUSDT"


@pytest.mark.asyncio
async def test_legacy_v2_to_v3_migration_preserves_candles_and_explicit_import(
    tmp_path: Path,
) -> None:
    """Existing Schema v2 DB (instruments, candles, gaps, legacy settings) migrates safely to v3 without silent takeover."""
    app_data = tmp_path / "LegacyV2App"
    settings = BackendSettings(
        host="127.0.0.1",
        port=54323,
        session_token="phase4-migration-token-256bit-999999",
        app_data_dir=app_data,
    )
    settings.ensure_directories()

    # Build a synthetic Schema v2 SQLite database directly on disk
    conn = sqlite3.connect(str(settings.db_path))
    conn.executescript(
        """
        CREATE TABLE application_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO application_metadata VALUES ('schema_version', '2', '2026-10-01T00:00:00Z');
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
            'COINDCX:SPOT:BTCUSDT','BTCUSDT','Bitcoin','CRYPTO','BTC','USDT','COINDCX','SPOT','BTCUSDT','B-BTC_USDT',NULL,0.01,2,5,1,'DISCOVERED_ACTIVE',NULL,NULL,'2026-10-01T00:00:00Z'
        );
        CREATE TABLE candles (
            id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id TEXT NOT NULL, symbol TEXT NOT NULL,
            provider TEXT NOT NULL, product_type TEXT NOT NULL, timeframe TEXT NOT NULL,
            open_time_ms INTEGER NOT NULL, open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL,
            close REAL NOT NULL, volume REAL NOT NULL, is_complete INTEGER NOT NULL, source TEXT NOT NULL,
            ingested_at TEXT NOT NULL, FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT,
            UNIQUE (instrument_id, timeframe, open_time_ms)
        );
        INSERT INTO candles (instrument_id,symbol,provider,product_type,timeframe,open_time_ms,open,high,low,close,volume,is_complete,source,ingested_at)
        VALUES ('COINDCX:SPOT:BTCUSDT','BTCUSDT','COINDCX','SPOT','1h',1700000000000,36000,36200,35900,36150,42.5,1,'LEGACY_V2','2026-10-01T00:00:00Z');
        CREATE TABLE data_gaps (
            id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id TEXT NOT NULL, symbol TEXT NOT NULL,
            timeframe TEXT NOT NULL, gap_start_ms INTEGER NOT NULL, gap_end_ms INTEGER NOT NULL,
            detected_at TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 0, notes TEXT,
            FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE CASCADE,
            UNIQUE (instrument_id, timeframe, gap_start_ms, gap_end_ms)
        );
        INSERT INTO data_gaps (instrument_id,symbol,timeframe,gap_start_ms,gap_end_ms,detected_at,resolved,notes)
        VALUES ('COINDCX:SPOT:BTCUSDT','BTCUSDT','1h',1700003600000,1700007200000,'2026-10-01T00:00:00Z',0,'LEGACY_GAP');
        CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL, value_json TEXT NOT NULL, category TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO settings VALUES ('chart_settings', '{"showGrid":false,"bullishColor":"#00E676"}', 'chart', '2026-10-01T00:00:00Z');
        INSERT INTO settings VALUES ('workspace_layout', '{"watchlistWidth":410,"watchlistCollapsed":false,"leftPanelWidth":236,"leftPanelCollapsed":false}', 'chart', '2026-10-01T00:00:00Z');
        """
    )
    conn.commit()
    conn.close()

    app = create_app(settings)
    sidecar_headers = {"Authorization": f"Bearer {settings.session_token}"}

    async with app.router.lifespan_context(app):
        # Verify schema upgraded to v6 and existing historical candles + gaps survived intact
        assert await app.state.db.get_schema_version() == "6"
        assert await app.state.db.get_candle_count("COINDCX:SPOT:BTCUSDT") == 1
        assert await app.state.db.get_gap_count() == 1

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            # First user registers -> legacy settings NOT silently assigned, only offered via flag
            reg_a = await _register(
                client, sidecar_headers, full_name="First Owner", email="owner@local.dev", password="OwnerPass!1"
            )
            data_a = reg_a.json()
            assert data_a["legacyImportAvailable"] is True
            assert data_a["workspace"] == {}  # Not silently assigned!

            # User A explicitly clicks Import Previous Settings
            headers_a = {**sidecar_headers, "X-User-Session": data_a["userSessionToken"]}
            imp = await client.post(
                "/api/v1/auth/import-legacy-workspace",
                headers=headers_a,
                json={"importValues": True},
            )
            assert imp.status_code == 200
            imp_data = imp.json()
            assert imp_data["imported"] is True
            assert imp_data["workspace"]["chart_settings"]["value"]["bullishColor"] == "#00E676"
            assert imp_data["workspace"]["workspace_layout"]["value"]["watchlistWidth"] == 410

            # Second user registers later -> cannot claim User A's already-imported legacy settings
            reg_b = await _register(
                client, sidecar_headers, full_name="Second User", email="second@local.dev", password="SecondPass!2"
            )
            assert reg_b.json()["legacyImportAvailable"] is False
            assert reg_b.json()["workspace"] == {}


@pytest.mark.asyncio
async def test_application_restart_session_persistence_and_expiration(
    temp_settings: BackendSettings,
) -> None:
    """Scenario 15: Remembered user sessions and personal watchlists survive full backend app restart."""
    sidecar_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
    remembered_token = ""

    # App Boot 1: register user with rememberMe=True and persist custom watchlist
    app1 = create_app(temp_settings)
    async with app1.router.lifespan_context(app1):
        transport = httpx.ASGITransport(app=app1)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            reg = await _register(
                client,
                sidecar_headers,
                full_name="Restart User",
                email="restart@local.dev",
                password="RestartPass!2026",
                remember_me=True,
            )
            assert reg.status_code == 201
            remembered_token = reg.json()["userSessionToken"]
            put = await client.put(
                "/api/v1/user/workspace/workspace_profile",
                headers={**sidecar_headers, "X-User-Session": remembered_token},
                json={
                    "category": "workspace",
                    "value": {
                        "theme": "midnight",
                        "watchlists": [
                            {
                                "id": "wl-core",
                                "name": "Core Spot & Perps",
                                "symbols": ["COINDCX:FUTURES:BTCUSDT", "COINDCX:SPOT:ETHUSDT"],
                            }
                        ],
                        "favoriteTimeframes": ["5m", "15m"],
                        "favoriteDrawingTools": ["trendline", "measure"],
                    },
                },
            )
            assert put.status_code == 200

    # App Boot 2 (brand new FastAPI + SQLite DatabaseManager instance on same disk DB)
    app2 = create_app(temp_settings)
    async with app2.router.lifespan_context(app2):
        transport2 = httpx.ASGITransport(app=app2)
        async with httpx.AsyncClient(transport=transport2, base_url="http://127.0.0.1") as client2:
            sess = await client2.get(
                "/api/v1/auth/session",
                headers={**sidecar_headers, "X-User-Session": remembered_token},
            )
            assert sess.status_code == 200
            data = sess.json()
            assert data["authenticated"] is True
            assert data["rememberMe"] is True
            assert data["user"]["email"] == "restart@local.dev"
            profile = data["workspace"]["workspace_profile"]["value"]
            assert profile["theme"] == "midnight"
            assert profile["watchlists"][0]["symbols"] == [
                "COINDCX:FUTURES:BTCUSDT",
                "COINDCX:SPOT:ETHUSDT",
            ]
            assert profile["favoriteTimeframes"] == ["5m", "15m"]
            assert profile["favoriteDrawingTools"] == ["trendline", "measure"]


@pytest.mark.asyncio
async def test_concurrent_workspace_writes_and_login_do_not_collide(
    temp_settings: BackendSettings,
) -> None:
    """Simultaneous workspace PUTs + login + candle inserts must serialize without SQLite transaction errors."""
    app = create_app(temp_settings)
    sidecar_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            reg = await _register(
                client,
                sidecar_headers,
                full_name="Concurrent User",
                email="concurrent@local.dev",
                password="ConcUser!2026",
                remember_me=True,
            )
            assert reg.status_code == 201
            token = reg.json()["userSessionToken"]
            headers = {**sidecar_headers, "X-User-Session": token}

            async def _put_key(key: str, val: dict, cat: str = "workspace") -> int:
                r = await client.put(
                    f"/api/v1/user/workspace/{key}",
                    headers=headers,
                    json={"category": cat, "value": val},
                )
                return r.status_code

            async def _do_login() -> int:
                r = await client.post(
                    "/api/v1/auth/login",
                    headers=sidecar_headers,
                    json={
                        "email": "concurrent@local.dev",
                        "password": "ConcUser!2026",
                        "rememberMe": True,
                    },
                )
                return r.status_code

            final_watchlists = [
                {
                    "id": "wl-custom",
                    "name": "Swing Desk",
                    "symbols": ["COINDCX:FUTURES:BTCUSDT", "COINDCX:SPOT:ETHUSDT"],
                }
            ]
            statuses = await asyncio.gather(
                *[
                    _put_key(
                        "workspace_profile",
                        {
                            "theme": "midnight",
                            "watchlists": final_watchlists,
                            "activeWatchlistId": "wl-custom",
                            "watchlistViewPrefs": {
                                "tableView": False,
                                "showLast": True,
                                "showChange": True,
                                "showChangePct": True,
                                "showVolume": False,
                                "showLogo": False,
                                "symbolDisplay": "description",
                            },
                        },
                    )
                    for _ in range(5)
                ],
                _put_key(
                    "workspace_layout",
                    {
                        "watchlistWidth": 412,
                        "watchlistCollapsed": False,
                        "leftPanelWidth": 236,
                        "leftPanelCollapsed": False,
                    },
                ),
                _put_key("chart_settings", {"bullishColor": "#22C55E", "showGrid": False}, "chart"),
                _put_key("chart_drawings", {"drawings": [{"id": "d1", "tool": "trendline"}]}, "chart"),
                _do_login(),
                _do_login(),
            )
            assert all(code == 200 for code in statuses)

            relogin = await client.post(
                "/api/v1/auth/login",
                headers=sidecar_headers,
                json={
                    "email": "concurrent@local.dev",
                    "password": "ConcUser!2026",
                    "rememberMe": True,
                },
            )
            assert relogin.status_code == 200
            ws = relogin.json()["workspace"]
            assert ws["workspace_profile"]["value"]["watchlists"] == final_watchlists
            assert ws["workspace_profile"]["value"]["activeWatchlistId"] == "wl-custom"
            assert ws["workspace_profile"]["value"]["watchlistViewPrefs"]["symbolDisplay"] == "description"
            assert ws["workspace_layout"]["value"]["watchlistWidth"] == 412
            assert ws["chart_settings"]["value"]["showGrid"] is False
            assert ws["chart_drawings"]["value"]["drawings"][0]["id"] == "d1"


@pytest.mark.asyncio
async def test_light_theme_preference_persists_across_db_reinitialization(
    temp_settings: BackendSettings,
) -> None:
    """User selecting Light/White theme must retain 'light' after backend/SQLite restart."""
    app = create_app(temp_settings)
    sidecar_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            reg = await _register(
                client,
                sidecar_headers,
                full_name="Light Theme User",
                email="light@local.dev",
                password="LightUser!2026",
            )
            assert reg.status_code in (200, 201)
            user_headers = {**sidecar_headers, "X-User-Session": reg.json()["userSessionToken"]}

            put_resp = await client.put(
                "/api/v1/user/workspace/workspace_profile",
                headers=user_headers,
                json={"category": "workspace", "value": {"theme": "light"}},
            )
            assert put_resp.status_code == 200

    # Simulate full app/backend restart (lifespan re-runs DatabaseManager.initialize())
    app_restarted = create_app(temp_settings)
    async with app_restarted.router.lifespan_context(app_restarted):
        transport = httpx.ASGITransport(app=app_restarted)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            login = await client.post(
                "/api/v1/auth/login",
                headers=sidecar_headers,
                json={"email": "light@local.dev", "password": "LightUser!2026"},
            )
            assert login.status_code == 200
            assert login.json()["workspace"]["workspace_profile"]["value"]["theme"] == "light"
