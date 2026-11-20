"""REST API Router Module for Insiderview Desktop Backend."""

from __future__ import annotations

import secrets
import sqlite3
import time
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status

from app.auth import AuthError, LocalSQLiteAuthProvider
from app.db import VALID_TIMEFRAMES, CandleInput, DatabaseManager, is_valid_timeframe
from app.diagnostics import log_event
from app.market_data import FOREX_CAPABILITY_MATRIX, MarketDataService
from app.market_data.aggregator import FUTURES_CAPABILITY_MATRIX, SPOT_CAPABILITY_MATRIX
from app.market_data.options import fetch_options_chain, get_supported_options_underlyings


async def verify_session_token(
    request: Request,
    authorization: str | None = Header(default=None),
) -> None:
    """Validate Bearer token using constant-time comparison."""
    if not authorization or not authorization.startswith("Bearer "):
        log_event(
            "authentication_failure",
            "Missing or malformed Authorization Bearer header",
            level=30,
            details={
                "path": request.url.path,
                "client": request.client.host if request.client else "unknown",
            },
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or malformed Authorization header",
        )
    provided_token = authorization.removeprefix("Bearer ").strip()
    expected_token = request.app.state.settings.session_token
    if not secrets.compare_digest(provided_token, expected_token):
        log_event(
            "authentication_failure",
            "Invalid session token rejected",
            level=30,
            details={
                "path": request.url.path,
                "client": request.client.host if request.client else "unknown",
            },
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid session token",
        )


def create_api_router() -> APIRouter:
    router = APIRouter(prefix="/api/v1", dependencies=[Depends(verify_session_token)])

    @router.get("/health")
    async def get_health(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        settings = request.app.state.settings
        ws_manager = request.app.state.ws_manager
        journal_mode = await db.get_journal_mode()
        fk_enabled = await db.get_foreign_keys_enabled()
        schema_version = await db.get_schema_version()
        instrument_count = await db.get_instrument_count()
        uptime_sec = round(time.time() - request.app.state.started_at, 2)

        log_event(
            "backend_connection_verified",
            "Authenticated health check succeeded",
            details={
                "uptime_sec": uptime_sec,
                "instrument_count": instrument_count,
                "ws_clients": ws_manager.active_count,
            },
        )
        return {
            "status": "ok",
            "service": settings.app_name,
            "version": settings.app_version,
            "uptimeSeconds": uptime_sec,
            "wsClients": ws_manager.active_count,
            "database": {
                "connected": True,
                "path": str(settings.db_path),
                "journalMode": journal_mode,
                "foreignKeys": fk_enabled,
                "schemaVersion": schema_version,
                "instrumentCount": instrument_count,
            },
        }

    @router.get("/diagnostics")
    async def get_diagnostics(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        settings = request.app.state.settings
        ws_manager = request.app.state.ws_manager
        market_service: MarketDataService = request.app.state.market_service
        tables = await db.get_tables()
        instrument_count = await db.get_instrument_count()
        candle_count = await db.get_candle_count()
        catalog_counts = await db.get_catalog_counts_by_product()
        return {
            "status": "healthy",
            "version": settings.app_version,
            "host": settings.host,
            "port": settings.port,
            "wsClients": ws_manager.active_count,
            "dataDir": str(settings.data_dir),
            "logsDir": str(settings.logs_dir),
            "dbPath": str(settings.db_path),
            "tables": tables,
            "instrumentCount": instrument_count,
            "candleCount": candle_count,
            "catalogCounts": catalog_counts,
            "exchangeConnections": market_service.discovery_summary.status,
            "discoveryStatus": market_service.discovery_summary.model_dump(),
            "streamStatus": market_service.get_stream_status(),
        }

    @router.get("/instruments")
    async def get_instruments(
        request: Request,
        category: str | None = Query(default=None),
        provider: str | None = Query(default=None),
        productType: str | None = Query(default=None),
        search: str | None = Query(default=None),
        activeOnly: bool = Query(default=True),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        items = await db.list_instruments(
            category=category,
            provider=provider,
            product_type=productType,
            search=search,
            active_only=activeOnly,
        )
        return {
            "count": len(items),
            "instruments": items,
        }

    @router.post("/instruments/refresh")
    async def refresh_instruments(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        summary = await market_service.refresh_coindcx_catalog(db)
        await db.sync_exness_catalog()
        await db.sync_binance_catalog()
        await db.sync_fyers_catalog()
        catalog_counts = await db.get_catalog_counts_by_product()
        total_active = await db.get_instrument_count(active_only=True)
        return {
            "status": summary.status,
            "summary": summary.model_dump(),
            "catalogCounts": catalog_counts,
            "totalActiveInstruments": total_active,
        }

    @router.get("/providers/status")
    async def get_providers_status(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        catalog_counts = await db.get_catalog_counts_by_product()
        total_active = await db.get_instrument_count(active_only=True)
        return {
            "discovery": market_service.discovery_summary.model_dump(),
            "streamStatus": market_service.get_stream_status(),
            "exness": market_service.exness_provider.get_provider_status(),
            "catalogCounts": catalog_counts,
            "totalActiveInstruments": total_active,
            "capabilityMatrix": {
                "SPOT": {
                    tf: {
                        "nativeSupported": cap.is_native,
                        "nativeIntervalParam": cap.provider_interval_code,
                        "sourceTimeframe": cap.source_timeframe,
                    }
                    for tf, cap in SPOT_CAPABILITY_MATRIX.items()
                },
                "FUTURES": {
                    tf: {
                        "nativeSupported": cap.is_native,
                        "nativeIntervalParam": cap.provider_interval_code,
                        "sourceTimeframe": cap.source_timeframe,
                    }
                    for tf, cap in FUTURES_CAPABILITY_MATRIX.items()
                },
                "FOREX": {
                    tf: {
                        "nativeSupported": cap.is_native,
                        "nativeIntervalParam": cap.provider_interval_code,
                        "sourceTimeframe": cap.source_timeframe,
                    }
                    for tf, cap in FOREX_CAPABILITY_MATRIX.items()
                },
            },
        }

    @router.get("/providers/exness/config")
    async def get_exness_config(request: Request) -> dict[str, Any]:
        market_service: MarketDataService = request.app.state.market_service
        return market_service.get_exness_config_view()

    @router.post("/providers/exness/config")
    async def post_exness_config(
        request: Request, payload: dict[str, Any]
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.configure_exness(
            db=db,
            account_id=payload.get("accountId") or payload.get("account_id"),
            api_key=payload.get("apiKey") or payload.get("api_key"),
            api_secret=payload.get("apiSecret") or payload.get("api_secret"),
            rest_base_url=payload.get("restBaseUrl") or payload.get("rest_base_url"),
            ws_url=payload.get("wsUrl") or payload.get("ws_url"),
            environment=payload.get("environment", "real"),
            symbol_suffix=payload.get("symbolSuffix") or payload.get("symbol_suffix") or "",
            enabled=bool(payload.get("enabled", True)),
        )

    @router.post("/providers/exness/test")
    async def post_exness_test(
        request: Request, payload: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.test_exness_connection(payload=payload)

    @router.post("/providers/exness/disconnect")
    async def post_exness_disconnect(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.clear_exness_config(db=db)

    @router.post("/providers/exness/runtime-credentials")
    async def post_exness_runtime_credentials(
        request: Request, payload: dict[str, Any]
    ) -> dict[str, Any]:
        market_service: MarketDataService = request.app.state.market_service
        ok = await market_service.set_exness_runtime_credentials(
            api_key=payload.get("apiKey") or payload.get("api_key"),
            api_secret=payload.get("apiSecret") or payload.get("api_secret"),
            account_id=payload.get("accountId") or payload.get("account_id"),
        )
        return {"success": ok}

    @router.get("/providers/exness/legacy-migration")
    async def get_exness_legacy_migration(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.check_exness_legacy_plaintext_credentials(db)

    @router.post("/providers/exness/purge-plaintext-from-db")
    async def post_exness_purge_plaintext(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.purge_exness_plaintext_credentials(db)

    @router.get("/providers/fyers/config")
    async def get_fyers_config(request: Request) -> dict[str, Any]:
        market_service: MarketDataService = request.app.state.market_service
        return market_service.get_fyers_config_view()

    @router.get("/providers/fyers/legacy-migration")
    async def get_fyers_legacy_migration(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.check_fyers_legacy_plaintext_credentials(db)

    @router.post("/providers/fyers/purge-plaintext-from-db")
    async def post_fyers_purge_plaintext(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.purge_fyers_plaintext_credentials(db)

    @router.post("/providers/fyers/runtime-credentials")
    async def post_fyers_runtime_credentials(
        request: Request, payload: dict[str, Any]
    ) -> dict[str, Any]:
        market_service: MarketDataService = request.app.state.market_service
        ok = await market_service.set_fyers_runtime_credentials(
            secret_key=payload.get("secretKey") or payload.get("secret_key"),
            pin=payload.get("pin"),
            totp_key=payload.get("totpKey") or payload.get("totp_key"),
            access_token=payload.get("accessToken") or payload.get("access_token"),
        )
        return {"success": ok}

    @router.post("/providers/fyers/config")
    async def post_fyers_config(
        request: Request, payload: dict[str, Any]
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.configure_fyers(
            db=db,
            app_id=payload.get("appId") or payload.get("app_id"),
            fyers_id=payload.get("fyersId") or payload.get("fyers_id"),
            enabled=bool(payload.get("enabled", True)),
        )

    @router.post("/providers/fyers/test")
    async def post_fyers_test(
        request: Request, payload: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.test_fyers_connection(payload=payload)

    @router.post("/providers/fyers/disconnect")
    async def post_fyers_disconnect(request: Request) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        return await market_service.clear_fyers_config(db=db)

    @router.get("/candles")
    async def get_candles(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        timeframe: str = Query(default="1h"),
        limit: int = Query(default=1000, ge=1, le=5000),
        startTimeMs: int | None = Query(default=None),
        endTimeMs: int | None = Query(default=None),
        autoBackfill: bool = Query(default=False),
        forceRefresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        cache = request.app.state.market_cache
        market_service: MarketDataService = request.app.state.market_service
        if not is_valid_timeframe(timeframe):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported timeframe: {timeframe}",
            )
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        return await market_service.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier=target_id,
            timeframe=timeframe,
            limit=limit,
            start_time_ms=startTimeMs,
            end_time_ms=endTimeMs,
            auto_backfill=autoBackfill,
            force_refresh=forceRefresh,
        )

    @router.post("/candles", status_code=201)
    async def post_candle(request: Request, candle: CandleInput) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        try:
            await db.insert_candle(candle, upsert=False)
        except sqlite3.IntegrityError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Duplicate candle or unknown symbol: {exc}",
            ) from exc
        return {"status": "inserted", "symbol": candle.symbol, "openTimeMs": candle.open_time_ms}

    @router.get("/settings/{key}")
    async def get_setting_by_key(
        request: Request,
        key: str,
        x_user_session: str | None = Header(default=None),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        if x_user_session:
            auth_provider: LocalSQLiteAuthProvider = request.app.state.auth_provider
            try:
                sess = await auth_provider.validate_session(x_user_session)
            except AuthError as exc:
                raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
            user_rec = await auth_provider.workspace.get_setting(sess["user"]["id"], key)
            return {
                "key": key,
                "exists": user_rec is not None,
                "value": user_rec["value"] if user_rec else None,
                "version": user_rec["version"] if user_rec else None,
                "updatedAt": user_rec["updatedAt"] if user_rec else None,
            }

        record = await db.get_setting(key)
        return {
            "key": key,
            "exists": record is not None,
            "value": record["value"] if record else None,
            "updatedAt": record["updatedAt"] if record else None,
        }

    @router.put("/settings/{key}")
    async def put_setting_by_key(
        request: Request,
        key: str,
        payload: dict[str, Any],
        x_user_session: str | None = Header(default=None),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        value = payload.get("value")
        if not isinstance(value, dict):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Setting payload 'value' must be a JSON object",
            )
        category = str(payload.get("category", "chart"))
        if x_user_session:
            auth_provider: LocalSQLiteAuthProvider = request.app.state.auth_provider
            try:
                sess = await auth_provider.validate_session(x_user_session)
                expected_ver = payload.get("expectedVersion")
                return await auth_provider.workspace.upsert_setting(
                    user_id=sess["user"]["id"],
                    key=key,
                    value=value,
                    category=category,
                    expected_version=int(expected_ver) if expected_ver is not None else None,
                )
            except AuthError as exc:
                raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
            except ValueError as exc:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
            except sqlite3.OperationalError as exc:
                err_msg = str(exc).lower()
                if "locked" in err_msg or "busy" in err_msg:
                    raise HTTPException(
                        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                        detail="Database busy or locked during workspace save",
                        headers={"Retry-After": "1"},
                    ) from exc
                raise

        saved = await db.upsert_setting(key=key, value=value, category=category)
        return saved

    # --- User Accounts, Sessions & Protected Per-User Workspace Routes ---

    async def require_authenticated_user(
        request: Request,
        x_user_session: str | None = Header(default=None),
    ) -> dict[str, Any]:
        if not x_user_session:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="User authentication session required.",
            )
        auth_provider: LocalSQLiteAuthProvider = request.app.state.auth_provider
        try:
            return await auth_provider.validate_session(x_user_session)
        except AuthError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    @router.post("/auth/register", status_code=201)
    async def post_auth_register(request: Request, payload: dict[str, Any]) -> dict[str, Any]:
        auth_provider: LocalSQLiteAuthProvider = request.app.state.auth_provider
        try:
            return await auth_provider.register(
                full_name=str(payload.get("fullName") or ""),
                email=str(payload.get("email") or ""),
                password=str(payload.get("password") or ""),
                confirm_password=str(payload.get("confirmPassword") or ""),
                accept_terms=bool(payload.get("acceptTerms", False)),
                remember_me=bool(payload.get("rememberMe", False)),
            )
        except AuthError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    @router.post("/auth/login")
    async def post_auth_login(request: Request, payload: dict[str, Any]) -> dict[str, Any]:
        auth_provider: LocalSQLiteAuthProvider = request.app.state.auth_provider
        try:
            return await auth_provider.login(
                email=str(payload.get("email") or ""),
                password=str(payload.get("password") or ""),
                remember_me=bool(payload.get("rememberMe", False)),
            )
        except AuthError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    @router.get("/auth/session")
    async def get_auth_session(
        session_info: dict[str, Any] = Depends(require_authenticated_user),
    ) -> dict[str, Any]:
        return session_info

    @router.post("/auth/logout")
    async def post_auth_logout(
        request: Request,
        x_user_session: str | None = Header(default=None),
    ) -> dict[str, Any]:
        if not x_user_session:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Missing user session token.",
            )
        auth_provider: LocalSQLiteAuthProvider = request.app.state.auth_provider
        market_service: MarketDataService = request.app.state.market_service
        revoked = await auth_provider.logout(x_user_session)
        await market_service.stop_live_streams()
        return {"status": "LOGGED_OUT", "revoked": revoked}

    @router.post("/auth/import-legacy-workspace")
    async def post_import_legacy_workspace(
        request: Request,
        payload: dict[str, Any],
        session_info: dict[str, Any] = Depends(require_authenticated_user),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        auth_provider: LocalSQLiteAuthProvider = request.app.state.auth_provider
        user_id = session_info["user"]["id"]
        import_values = bool(payload.get("importValues", True))
        outcome = await db.claim_legacy_settings_for_user(
            user_id, import_values=import_values
        )
        workspace = await auth_provider.workspace.get_all_settings(user_id)
        return {
            **outcome,
            "workspace": workspace,
        }

    @router.get("/user/workspace")
    async def get_user_workspace(
        request: Request,
        session_info: dict[str, Any] = Depends(require_authenticated_user),
    ) -> dict[str, Any]:
        auth_provider: LocalSQLiteAuthProvider = request.app.state.auth_provider
        user_id = session_info["user"]["id"]
        settings_map = await auth_provider.workspace.get_all_settings(user_id)
        return {
            "userId": user_id,
            "settings": settings_map,
        }

    @router.put("/user/workspace/{key}")
    async def put_user_workspace_key(
        request: Request,
        key: str,
        payload: dict[str, Any],
        session_info: dict[str, Any] = Depends(require_authenticated_user),
    ) -> dict[str, Any]:
        auth_provider: LocalSQLiteAuthProvider = request.app.state.auth_provider
        value = payload.get("value")
        if not isinstance(value, dict):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Workspace setting 'value' must be a JSON object",
            )
        category = str(payload.get("category", "workspace"))
        expected_ver = payload.get("expectedVersion")
        try:
            return await auth_provider.workspace.upsert_setting(
                user_id=session_info["user"]["id"],
                key=key,
                value=value,
                category=category,
                expected_version=int(expected_ver) if expected_ver is not None else None,
            )
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        except sqlite3.OperationalError as exc:
            err_msg = str(exc).lower()
            if "locked" in err_msg or "busy" in err_msg:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Database busy or locked during workspace save",
                    headers={"Retry-After": "1"},
                ) from exc
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Database operational error: {exc}",
            ) from exc

    @router.get("/stream/status")
    async def get_stream_status(request: Request) -> dict[str, Any]:
        market_service: MarketDataService = request.app.state.market_service
        return market_service.get_stream_status()

    @router.post("/stream/subscribe")
    async def post_stream_subscribe(
        request: Request, payload: dict[str, Any]
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        cache = request.app.state.market_cache
        market_service: MarketDataService = request.app.state.market_service

        instrument_id = str(payload.get("instrumentId") or payload.get("symbol") or "").strip()
        timeframe = str(payload.get("timeframe") or "1h").strip()
        exclusive_view = bool(payload.get("exclusiveView", True))
        auto_backfill = bool(payload.get("autoBackfill", True))

        if len(instrument_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="instrumentId or symbol must be provided",
            )
        if not is_valid_timeframe(timeframe):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported timeframe: {timeframe}",
            )
        return await market_service.subscribe_live_series(
            db=db,
            cache=cache,
            identifier=instrument_id,
            timeframe=timeframe,
            exclusive_view=exclusive_view,
            auto_backfill=auto_backfill,
        )

    @router.post("/stream/unsubscribe")
    async def post_stream_unsubscribe(
        request: Request, payload: dict[str, Any]
    ) -> dict[str, Any]:
        market_service: MarketDataService = request.app.state.market_service
        instrument_id = str(payload.get("instrumentId") or payload.get("symbol") or "").strip()
        timeframe_raw = payload.get("timeframe")
        timeframe = str(timeframe_raw).strip() if isinstance(timeframe_raw, str) else None
        if len(instrument_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="instrumentId or symbol must be provided",
            )
        return await market_service.unsubscribe_live_series(
            identifier=instrument_id,
            timeframe=timeframe,
        )

    @router.get("/footprint")
    async def get_footprint_clusters(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        timeframe: str = Query(default="1m"),
        startTimeMs: int | None = Query(default=None),
        endTimeMs: int | None = Query(default=None),
        limit: int = Query(default=50, ge=1, le=500),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        if not is_valid_timeframe(timeframe):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported timeframe: {timeframe}",
            )
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        return await market_service.get_footprint_data(
            db=db,
            identifier=target_id,
            timeframe=timeframe,
            start_time_ms=startTimeMs,
            end_time_ms=endTimeMs,
            limit=limit,
        )

    @router.get("/footprint/inner")
    async def get_inner_footprint_clusters(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        timeframe: str = Query(default="15m"),
        startTimeMs: int | None = Query(default=None),
        endTimeMs: int | None = Query(default=None),
        limit: int = Query(default=30, ge=1, le=200),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        cache = request.app.state.market_cache
        market_service: MarketDataService = request.app.state.market_service
        if not is_valid_timeframe(timeframe):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported timeframe: {timeframe}",
            )
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        return await market_service.get_inner_footprint_data(
            db=db,
            cache=cache,
            identifier=target_id,
            timeframe=timeframe,
            start_time_ms=startTimeMs,
            end_time_ms=endTimeMs,
            limit=limit,
        )

    @router.get("/footprint/latest")
    async def get_latest_footprint(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        timeframe: str = Query(default="1m"),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        if not is_valid_timeframe(timeframe):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported timeframe: {timeframe}",
            )
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        return await market_service.get_latest_footprint_data(
            db=db,
            identifier=target_id,
            timeframe=timeframe,
        )

    @router.get("/footprint/availability")
    async def get_footprint_availability(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        timeframe: str = Query(default="1m"),
        startTimeMs: int | None = Query(default=None),
        endTimeMs: int | None = Query(default=None),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        if not is_valid_timeframe(timeframe):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported timeframe: {timeframe}",
            )
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        return await market_service.get_footprint_availability(
            db=db,
            identifier=target_id,
            timeframe=timeframe,
            start_time_ms=startTimeMs,
            end_time_ms=endTimeMs,
        )

    @router.get("/volume-profile")
    async def get_volume_profile(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        timeframe: str = Query(default="15m"),
        startTimeMs: int | None = Query(default=None),
        endTimeMs: int | None = Query(default=None),
        limit: int = Query(default=300, ge=10, le=2000),
        rows: int = Query(default=70, ge=10, le=200),
        valueAreaPercent: float = Query(default=70.0, ge=10.0, le=99.0),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        if not is_valid_timeframe(timeframe):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported timeframe: {timeframe}",
            )
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        return await market_service.get_volume_profile_data(
            db=db,
            identifier=target_id,
            timeframe=timeframe,
            start_time_ms=startTimeMs,
            end_time_ms=endTimeMs,
            limit=limit,
            rows_count=rows,
            value_area_pct=valueAreaPercent / 100.0,
        )

    @router.get("/delta-profile")
    async def get_delta_profile(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        timeframe: str = Query(default="15m"),
        startTimeMs: int | None = Query(default=None),
        endTimeMs: int | None = Query(default=None),
        ticksPerRow: int = Query(default=1, ge=1, le=100),
        limit: int = Query(default=500, ge=1, le=2000),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        if not is_valid_timeframe(timeframe):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported timeframe: {timeframe}",
            )
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        return await market_service.get_delta_profile_data(
            db=db,
            identifier=target_id,
            timeframe=timeframe,
            start_time_ms=startTimeMs,
            end_time_ms=endTimeMs,
            ticks_per_row=ticksPerRow,
            limit=limit,
        )

    @router.get("/orderbook")
    async def get_orderbook(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        depth: int = Query(default=50, ge=1, le=500),
        aggregationStep: float = Query(default=0.0, ge=0.0),
        forceRefresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        return await market_service.get_orderbook_data(
            db=db,
            identifier=target_id,
            depth=depth,
            aggregation_step=aggregationStep,
            force_refresh=forceRefresh,
        )

    @router.post("/orderbook/resync")
    async def post_orderbook_resync(request: Request, payload: dict[str, Any]) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        target_id = str(payload.get("instrumentId") or payload.get("symbol") or "").strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        depth = int(payload.get("depth") or 50)
        agg = float(payload.get("aggregationStep") or 0.0)
        return await market_service.get_orderbook_data(
            db=db,
            identifier=target_id,
            depth=max(1, min(500, depth)),
            aggregation_step=max(0.0, agg),
            force_refresh=True,
        )

    @router.get("/timesales")
    async def get_timesales(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        limit: int = Query(default=100, ge=1, le=300),
        seedRecent: bool = Query(default=True),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )
        return await market_service.get_timesales_data(
            db=db,
            identifier=target_id,
            limit=limit,
            seed_recent=seedRecent,
        )

    @router.get("/options/underlyings")
    async def get_options_underlyings(
        provider: str | None = Query(default=None, max_length=24),
    ) -> dict[str, Any]:
        return await get_supported_options_underlyings(provider=provider)

    @router.get("/options/chain")
    async def get_options_chain(
        underlying: str = Query(default="BTC", max_length=16),
        provider: str = Query(default="BINANCE", max_length=24),
        expiry: str | None = Query(default=None, max_length=24),
        spot_price: float | None = Query(default=None),
    ) -> dict[str, Any]:
        return await fetch_options_chain(
            underlying=underlying,
            provider=provider,
            expiry=expiry,
            spot_price=spot_price,
        )

    return router
