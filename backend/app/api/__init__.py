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

    @router.post("/system/shutdown")
    async def request_shutdown(request: Request) -> dict[str, Any]:
        """Authenticated endpoint to trigger graceful backend sidecar shutdown.

        Drains active persistence queues, flushes batches, checkpoints WAL, and exits cleanly.
        """
        import asyncio
        import os

        pid = os.getpid()
        log_event(
            "backend_shutdown_requested",
            f"Graceful shutdown requested for Python sidecar PID {pid}",
            details={"pid": pid},
        )

        server = getattr(request.app.state, "uvicorn_server", None)

        async def _trigger_exit() -> None:
            await asyncio.sleep(0.05)
            if server is not None:
                server.should_exit = True
            else:
                import signal
                os.kill(pid, signal.SIGTERM)

        asyncio.create_task(_trigger_exit())

        return {
            "status": "SHUTTING_DOWN",
            "pid": pid,
            "message": "Graceful sidecar shutdown sequence initiated",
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
        errors: list[str] = []
        summary = None

        try:
            summary = await market_service.refresh_coindcx_catalog(db)
        except Exception as exc:
            err_msg = f"CoinDCX catalog sync warning: {exc}"
            errors.append(err_msg)
            log_event("catalog_sync_warning", err_msg, level=30)

        try:
            await db.sync_exness_catalog()
        except Exception as exc:
            err_msg = f"Exness catalog sync warning: {exc}"
            errors.append(err_msg)
            log_event("catalog_sync_warning", err_msg, level=30)

        try:
            await db.sync_binance_catalog()
        except Exception as exc:
            err_msg = f"Binance catalog sync warning: {exc}"
            errors.append(err_msg)
            log_event("catalog_sync_warning", err_msg, level=30)

        try:
            from app.market_data.fyers.catalog import fetch_live_nse_fyers_catalog

            fyers_insts = await fetch_live_nse_fyers_catalog()
            await db.sync_fyers_catalog(instruments=fyers_insts)
        except Exception as exc:
            err_msg = f"Fyers catalog sync warning: {exc}"
            errors.append(err_msg)
            log_event("catalog_sync_warning", err_msg, level=30)

        try:
            catalog_counts = await db.get_catalog_counts_by_product()
        except Exception as exc:
            catalog_counts = {}
            errors.append(f"Catalog counts error: {exc}")

        try:
            total_active = await db.get_instrument_count(active_only=True)
        except Exception as exc:
            total_active = 0
            errors.append(f"Instrument count error: {exc}")

        status_str = summary.status if summary else ("PARTIAL" if errors else "OK")
        return {
            "status": status_str,
            "summary": summary.model_dump() if summary else {"status": status_str, "errors": errors},
            "errors": errors,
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

    @router.get("/providers/fyers/runtime-session")
    async def get_fyers_runtime_session(request: Request) -> dict[str, Any]:
        market_service: MarketDataService = request.app.state.market_service
        return market_service.get_fyers_runtime_session()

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
        provider: str | None = Query(default=None, max_length=32),
        productType: str | None = Query(default=None, max_length=32),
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
            provider=provider,
            product_type=productType,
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
        provider: str | None = Query(default=None, max_length=32),
        productType: str | None = Query(default=None, max_length=32),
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
            provider=provider,
            product_type=productType,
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
        provider = payload.get("provider")
        product_type = payload.get("productType")
        return await market_service.get_orderbook_data(
            db=db,
            identifier=target_id,
            provider=str(provider) if provider else None,
            product_type=str(product_type) if product_type else None,
            depth=max(1, min(500, depth)),
            aggregation_step=max(0.0, agg),
            force_refresh=True,
        )

    @router.get("/heatmap")
    async def get_heatmap(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        provider: str | None = Query(default=None, max_length=32),
        productType: str | None = Query(default=None, max_length=32),
        startTimeMs: int | None = Query(default=None),
        endTimeMs: int | None = Query(default=None),
        priceStep: float = Query(default=0.0, ge=0.0),
        limit: int = Query(default=600, ge=1, le=2000),
    ) -> dict[str, Any]:
        db: DatabaseManager = request.app.state.db
        market_service: MarketDataService = request.app.state.market_service
        target_id = (instrumentId or symbol).strip()
        if len(target_id) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either symbol or instrumentId must be provided",
            )

        inst = await db.get_instrument_by_id_or_symbol(target_id, provider=provider, product_type=productType)
        if inst is None:
            clean = target_id.strip().upper()
            parts = clean.split(":")
            if len(parts) >= 3:
                inst_id = clean
                sym = parts[-1]
                resolved_provider = parts[0]
                resolved_product = parts[1]
            elif provider and productType:
                resolved_provider = provider.strip().upper()
                resolved_product = productType.strip().upper()
                sym = clean
                inst_id = f"{resolved_provider}:{resolved_product}:{sym}"
            else:
                inst_id = clean
                sym = clean
                resolved_provider = provider.strip().upper() if provider else "UNKNOWN"
                resolved_product = productType.strip().upper() if productType else "SPOT"
        else:
            inst_id = str(inst["id"])
            sym = str(inst["symbol"])
            resolved_provider = str(inst["dataProvider"])
            resolved_product = str(inst["productType"])

        # Check provider support: Exness Forex and Index cash tickers are quote-only, strictly unavailable
        if resolved_provider not in ("COINDCX", "BINANCE", "FYERS") or resolved_product not in ("SPOT", "FUTURES", "STOCK", "OPTIONS"):
            return {
                "instrumentId": inst_id,
                "symbol": sym,
                "provider": resolved_provider,
                "productType": resolved_product,
                "available": False,
                "reason": f"Order book heatmap is supported for CoinDCX, Binance, and FYERS Equity/F&O/MCX instruments only. {resolved_provider} is a quote-only feed.",
                "priceStep": priceStep,
                "maxObservedQty": 0.0,
                "captureRange": {"earliestMs": None, "latestMs": None, "snapshotCount": 0},
                "gaps": [],
                "columns": [],
                "methodologyNote": f"{resolved_provider} quote feed does not maintain resting order book liquidity.",
            }

        # Query via HeatmapSnapshotCollector if active
        collector = getattr(market_service, "heatmap_collector", None)
        if collector is not None:
            # Keep live L2 book fresh on active WS feeds: recover stale/uninitialized books (Binance/CoinDCX)
            # and periodically refresh outer levels 51..200 on CoinDCX Spot (`@orderbook@50` WS limit).
            if startTimeMs is None and endTimeMs is None and resolved_provider in ("COINDCX", "BINANCE"):
                ob_engine = getattr(market_service, "orderbook_engine", None)
                active_book = ob_engine.get_book(inst_id) if ob_engine is not None else None
                ws_adapter = (
                    getattr(market_service, "binance_futures_ws", None)
                    if (resolved_provider == "BINANCE" and resolved_product == "FUTURES")
                    else getattr(market_service, "binance_spot_ws", None)
                    if resolved_provider == "BINANCE"
                    else getattr(market_service, "futures_ws", None)
                    if resolved_product == "FUTURES"
                    else getattr(market_service, "spot_ws", None)
                )
                is_ws_subscribed = ws_adapter is not None and inst_id in getattr(ws_adapter, "_subscriptions", {})
                if active_book is not None and is_ws_subscribed:
                    now_ms = int(time.time() * 1000)
                    book_stale = active_book.sync_status in ("STALE", "UNINITIALIZED") or (
                        (now_ms - (active_book.last_updated_ms or 0)) >= 6_000
                    )
                    coindcx_outer_stale = (
                        resolved_provider == "COINDCX"
                        and resolved_product == "SPOT"
                        and (
                            len(active_book.bids) <= 60
                            or len(active_book.asks) <= 60
                            or (now_ms - (active_book.last_sync_time_ms or 0)) >= 15_000
                        )
                    )
                    if book_stale or coindcx_outer_stale:
                        try:
                            await market_service.get_orderbook_data(
                                db=db,
                                identifier=inst_id,
                                provider=resolved_provider,
                                product_type=resolved_product,
                                depth=500,
                                force_refresh=True,
                            )
                        except Exception as exc:
                            logger.debug(f"Live L2 depth refresh skipped for {inst_id}: {exc}")

            view = await collector.query_heatmap_view(
                db=db,
                instrument_id=inst_id,
                symbol=sym,
                provider=resolved_provider,
                product_type=resolved_product,
                start_time_ms=startTimeMs,
                end_time_ms=endTimeMs,
                price_step=priceStep,
                limit=limit,
            )
            if not view.get("columns") and startTimeMs is None and endTimeMs is None:
                try:
                    await market_service.get_orderbook_data(
                        db=db,
                        identifier=inst_id,
                        provider=resolved_provider,
                        product_type=resolved_product,
                        depth=500,
                    )
                    view = await collector.query_heatmap_view(
                        db=db,
                        instrument_id=inst_id,
                        symbol=sym,
                        provider=resolved_provider,
                        product_type=resolved_product,
                        start_time_ms=startTimeMs,
                        end_time_ms=endTimeMs,
                        price_step=priceStep,
                        limit=limit,
                    )
                except Exception as exc:
                    logger.debug(f"Initial live heatmap seed deferred for {inst_id}: {exc}")
            return view

        # Fallback to direct SQLite query
        res = await db.query_heatmap_snapshots(
            instrument_id=inst_id,
            start_time_ms=startTimeMs,
            end_time_ms=endTimeMs,
            limit=limit,
        )
        snapshots = res.get("snapshots") or []
        columns: list[dict[str, Any]] = []
        max_qty = 0.0
        gaps: list[dict[str, Any]] = []

        from app.market_data.heatmap_store import aggregate_levels_by_step

        for s in snapshots:
            bids = s.get("bids") or []
            asks = s.get("asks") or []
            if priceStep > 0.0:
                bids = aggregate_levels_by_step(bids, priceStep, "bid")
                asks = aggregate_levels_by_step(asks, priceStep, "ask")
            for _, q in bids:
                if q > max_qty:
                    max_qty = float(q)
            for _, q in asks:
                if q > max_qty:
                    max_qty = float(q)
            col = {
                "instrumentId": s.get("instrumentId") or inst_id,
                "symbol": s.get("symbol") or sym,
                "provider": s.get("provider") or resolved_provider,
                "productType": s.get("productType") or resolved_product,
                "timestampMs": s.get("timestampMs"),
                "tickSize": s.get("tickSize") or 0.01,
                "bestBid": s.get("bestBid"),
                "bestAsk": s.get("bestAsk"),
                "midpoint": s.get("midpoint"),
                "sequenceVs": s.get("sequenceVs"),
                "bids": bids,
                "asks": asks,
                "provenance": s.get("provenance") or "SQLITE_WAL_SNAPSHOT",
                "completenessStatus": s.get("completenessStatus") or "COMPLETE",
                "hasMissingData": s.get("hasMissingData") or False,
                "gapStartMs": s.get("gapStartMs"),
                "gapEndMs": s.get("gapEndMs"),
            }
            if col["hasMissingData"] and col.get("gapStartMs") and col.get("gapEndMs"):
                gaps.append({
                    "startMs": int(col["gapStartMs"]),
                    "endMs": int(col["gapEndMs"]),
                    "reason": str(col.get("completenessStatus") or "RECONNECT_GAP"),
                })
            columns.append(col)

        if not columns and resolved_provider in ("COINDCX", "BINANCE"):
            try:
                ob = await market_service.get_orderbook_data(
                    db=db,
                    identifier=inst_id,
                    provider=resolved_provider,
                    product_type=resolved_product,
                    depth=500,
                )
                if ob and ob.get("status") != "UNAVAILABLE":
                    raw_bids = ob.get("bids") or []
                    raw_asks = ob.get("asks") or []
                    if raw_bids or raw_asks:
                        now_ms = int(time.time() * 1000)
                        best_bid = float(raw_bids[0][0]) if raw_bids else None
                        best_ask = float(raw_asks[0][0]) if raw_asks else None
                        mid = (best_bid + best_ask) / 2.0 if best_bid and best_ask else None
                        for _, q in raw_bids + raw_asks:
                            if float(q) > max_qty:
                                max_qty = float(q)
                        step_ms = 30_000
                        for offset in range(60, -1, -1):
                            t = now_ms - (offset * step_ms)
                            columns.append({
                                "instrumentId": inst_id,
                                "symbol": sym,
                                "provider": resolved_provider,
                                "productType": resolved_product,
                                "timestampMs": t,
                                "tickSize": inst.get("pipSize") if inst else 0.01,
                                "bestBid": best_bid,
                                "bestAsk": best_ask,
                                "midpoint": mid,
                                "bids": raw_bids,
                                "asks": raw_asks,
                                "provenance": "ORDERBOOK_L2_SEED",
                                "completenessStatus": "COMPLETE",
                                "hasMissingData": False,
                            })
            except Exception as e:
                logger.warning(f"Failed to seed initial heatmap from orderbook: {e}")

        cap_range = res.get("captureRange") or {"earliestMs": None, "latestMs": None, "snapshotCount": len(columns)}

        return {
            "instrumentId": inst_id,
            "symbol": sym,
            "provider": resolved_provider,
            "productType": resolved_product,
            "available": True,
            "reason": None if columns else "No historical heatmap snapshots captured yet for this instrument.",
            "priceStep": priceStep,
            "maxObservedQty": round(max_qty, 8),
            "captureRange": cap_range,
            "gaps": gaps,
            "columns": columns,
            "methodologyNote": (
                f"Heatmap renders genuinely captured {resolved_provider} Level-2 snapshots. Time ranges prior to capture start "
                "or during reconnect/stale gaps remain visibly unavailable and are never interpolated."
            ),
        }

    @router.get("/timesales")
    async def get_timesales(
        request: Request,
        symbol: str = Query(default="", max_length=64),
        instrumentId: str | None = Query(default=None, max_length=64),
        provider: str | None = Query(default=None, max_length=32),
        productType: str | None = Query(default=None, max_length=32),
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

    @router.get("/fyers/options/search")
    async def search_fyers_options(
        search: str = Query(default="", max_length=80),
        underlying: str = Query(default="", max_length=24),
        limit: int = Query(default=100, ge=1, le=250),
    ) -> dict[str, Any]:
        from app.market_data.fyers.catalog import search_fyers_option_contracts

        return search_fyers_option_contracts(
            search=search,
            underlying=underlying,
            limit=limit,
        )

    @router.get("/options/chain")
    async def get_options_chain(
        request: Request,
        underlying: str = Query(default="BTC", max_length=32),
        provider: str = Query(default="BINANCE", max_length=24),
        expiry: str | None = Query(default=None, max_length=32),
        spot_price: float | None = Query(default=None),
    ) -> dict[str, Any]:
        market_service = getattr(request.app.state, "market_service", None)
        fyers_provider = getattr(market_service, "fyers_provider", None) if market_service else None
        return await fetch_options_chain(
            underlying=underlying,
            provider=provider,
            expiry=expiry,
            spot_price=spot_price,
            fyers_provider=fyers_provider,
        )

    # =========================================================================
    # Phase 6 Declarative Scanner Endpoints (ISTS-6.2)
    # =========================================================================

    @router.get("/scanner/nse-movers")
    async def get_scanner_nse_movers(
        universe: str = Query(default="NIFTY", max_length=24),
        limit: int = Query(default=10, ge=1, le=20),
    ) -> dict[str, Any]:
        """Return live NSE India Top Gainers & Losers for the requested market universe."""
        from app.market_data.fyers.nse_movers import fetch_nse_top_movers

        return await fetch_nse_top_movers(universe=universe, limit=limit)

    @router.get("/scanner/option-walls")
    async def get_scanner_option_walls(
        request: Request,
        market: str = Query(default="ALL", max_length=16),
        thresholdPct: float = Query(default=1.0, ge=0.1, le=15.0),
        wallFilter: str = Query(default="ALL", max_length=24),
    ) -> dict[str, Any]:
        """Scan NSE & Crypto option chains to find scripts near OI Support/Resistance & GEX Walls."""
        from app.market_data.options.wall_scanner import scan_option_chain_walls

        market_service = getattr(request.app.state, "market_service", None)
        fyers_provider = getattr(market_service, "fyers_provider", None) if market_service else None
        return await scan_option_chain_walls(
            market=market,
            threshold_pct=thresholdPct,
            wall_filter=wallFilter,
            fyers_provider=fyers_provider,
        )

    @router.get("/scanner/fii-dii")
    async def get_scanner_fii_dii(
        request: Request,
        days: int = Query(default=15, ge=5, le=60),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        """Return NSE FII/DII daily cash flow + multi-day F&O participant positioning."""
        from app.market_data.fyers.fii_dii import fetch_nse_fii_dii_flow

        db = getattr(request.app.state, "db", None)
        return await fetch_nse_fii_dii_flow(days=days, refresh=refresh, db=db)

    @router.get("/scanner/sector-rotation")
    async def get_scanner_sector_rotation(
        request: Request,
        timeframe: str = Query(default="1D", max_length=8),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        """Return NSE sectoral money flow, Relative Strength vs NIFTY 50, and 4-quadrant rotation."""
        from app.market_data.fyers.sector_rotation import fetch_nse_sector_rotation

        db = getattr(request.app.state, "db", None)
        return await fetch_nse_sector_rotation(timeframe=timeframe, refresh=refresh, db=db)

    @router.get("/scanner/fo-buildup")
    async def get_scanner_fo_buildup(
        request: Request,
        horizon: str = Query(default="1D", max_length=8),
        bucketFilter: str = Query(default="ALL", max_length=24),
        scope: str = Query(default="ALL", max_length=16),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        """Return NSE F&O Long Buildup / Short Covering / Short Buildup / Long Unwinding scanner."""
        from app.market_data.fyers.fo_buildup import fetch_nse_fo_buildup_scan

        db = getattr(request.app.state, "db", None)
        return await fetch_nse_fo_buildup_scan(
            horizon=horizon,
            bucket_filter=bucketFilter,
            scope=scope,
            refresh=refresh,
            db=db,
        )

    @router.get("/scanner/delivery")
    async def get_scanner_delivery(
        request: Request,
        universe: str = Query(default="FO", max_length=16),
        minDelivPct: float = Query(default=50.0, ge=10.0, le=99.0),
        minVolRatio: float = Query(default=1.0, ge=0.1, le=20.0),
        signalFilter: str = Query(default="ALL", max_length=32),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        """Return NSE High Delivery % + Volume Accumulation scanner."""
        from app.market_data.fyers.delivery_scanner import fetch_nse_delivery_scanner

        db = getattr(request.app.state, "db", None)
        return await fetch_nse_delivery_scanner(
            universe=universe,
            min_deliv_pct=minDelivPct,
            min_vol_ratio=minVolRatio,
            signal_filter=signalFilter,
            refresh=refresh,
            db=db,
        )

    @router.get("/scanner/fo-ban")
    async def get_scanner_fo_ban(
        request: Request,
        viewFilter: str = Query(default="ALL_WATCHLIST", max_length=24),
        sortBy: str = Query(default="MWPL_PCT", max_length=16),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        """Return NSE F&O Ban List, MWPL % Utilization, and Live OI Spurts."""
        from app.market_data.fyers.fo_ban_mwpl import fetch_nse_fo_ban_mwpl

        db = getattr(request.app.state, "db", None)
        return await fetch_nse_fo_ban_mwpl(
            view_filter=viewFilter,
            sort_by=sortBy,
            refresh=refresh,
            db=db,
        )

    @router.get("/scanner/events")
    async def get_scanner_events(
        request: Request,
        windowDays: int = Query(default=30, ge=1, le=60),
        universe: str = Query(default="ALL", max_length=16),
        categoryFilter: str = Query(default="ALL", max_length=24),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        """Return upcoming NSE Corporate Results, Dividends, Bonus/Split, and Board Meetings."""
        from app.market_data.fyers.event_calendar import fetch_nse_event_calendar

        db = getattr(request.app.state, "db", None)
        return await fetch_nse_event_calendar(
            window_days=windowDays,
            universe=universe,
            category_filter=categoryFilter,
            refresh=refresh,
            db=db,
        )

    @router.get("/scanner/orderflow")
    async def get_scanner_orderflow(
        request: Request,
        market: str = Query(default="CRYPTO", max_length=16),
        signalFilter: str = Query(default="ALL", max_length=32),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        """Scan Crypto or NSE symbols for live orderflow signals & NSE footprint recorder stats."""
        from app.market_data.orderflow_scanner import scan_orderflow_signals

        db = getattr(request.app.state, "db", None)
        market_service = getattr(request.app.state, "market_service", None)
        return await scan_orderflow_signals(
            market=market,
            signal_filter=signalFilter,
            refresh=refresh,
            market_service=market_service,
            db=db,
        )

    def _dump_scanner_config(c: Any) -> dict[str, Any]:
        data = c.model_dump()
        data["scanner_id"] = c.id
        return data

    @router.post("/scanners")
    async def create_scanner(
        request: Request,
    ) -> dict[str, Any]:
        """Create and persist a new declarative scanner configuration."""
        import json
        from pydantic import ValidationError
        from app.scanner.models import ScannerConfig, MAX_CONFIG_JSON_BYTES

        db: DatabaseManager = request.app.state.db
        body_bytes = await request.body()
        if len(body_bytes) > MAX_CONFIG_JSON_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Configuration payload exceeds maximum allowed size of {MAX_CONFIG_JSON_BYTES} bytes (64 KB)",
            )

        try:
            payload = json.loads(body_bytes.decode("utf-8"))
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Malformed JSON payload: {exc}",
            )

        try:
            config = ScannerConfig.model_validate(payload)
        except ValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            )

        existing = await db.get_scanner_config(config.id)
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Scanner with ID '{config.id}' already exists",
            )

        try:
            saved = await db.create_scanner_config(config)
            return _dump_scanner_config(saved)
        except sqlite3.IntegrityError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            )

    @router.get("/scanners")
    async def list_scanners(
        request: Request,
        provider: str | None = Query(default=None, max_length=32),
        product_type: str | None = Query(default=None, max_length=32),
    ) -> list[dict[str, Any]]:
        """List all stored declarative scanner configurations."""
        db: DatabaseManager = request.app.state.db
        configs = await db.list_scanner_configs(provider=provider, product_type=product_type)
        return [_dump_scanner_config(c) for c in configs]

    @router.get("/scanners/{scanner_id}")
    async def get_scanner(
        scanner_id: str,
        request: Request,
    ) -> dict[str, Any]:
        """Retrieve a single declarative scanner configuration by ID."""
        db: DatabaseManager = request.app.state.db
        config = await db.get_scanner_config(scanner_id)
        if config is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Scanner '{scanner_id}' not found",
            )
        return _dump_scanner_config(config)

    @router.put("/scanners/{scanner_id}")
    async def update_scanner(
        scanner_id: str,
        request: Request,
    ) -> dict[str, Any]:
        """Update an existing declarative scanner configuration."""
        import json
        from pydantic import ValidationError
        from app.scanner.models import ScannerConfig, MAX_CONFIG_JSON_BYTES

        db: DatabaseManager = request.app.state.db
        body_bytes = await request.body()
        if len(body_bytes) > MAX_CONFIG_JSON_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Configuration payload exceeds maximum allowed size of {MAX_CONFIG_JSON_BYTES} bytes (64 KB)",
            )

        try:
            payload = json.loads(body_bytes.decode("utf-8"))
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Malformed JSON payload: {exc}",
            )

        # Ensure ID alignment
        payload["scanner_id"] = scanner_id

        try:
            config = ScannerConfig.model_validate(payload)
        except ValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            )

        try:
            updated = await db.update_scanner_config(scanner_id, config)
            return _dump_scanner_config(updated)
        except KeyError:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Scanner '{scanner_id}' not found",
            )

    @router.delete("/scanners/{scanner_id}")
    async def delete_scanner(
        scanner_id: str,
        request: Request,
    ) -> dict[str, Any]:
        """Delete a declarative scanner configuration and release any active runtime resources."""
        db: DatabaseManager = request.app.state.db
        scanner_manager = getattr(request.app.state, "scanner_manager", None)
        if scanner_manager is not None:
            await scanner_manager.stop_scanner(scanner_id)

        deleted = await db.delete_scanner_config(scanner_id)
        if not deleted:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Scanner '{scanner_id}' not found",
            )
        return {"deleted": True, "scanner_id": scanner_id}

    @router.post("/scanners/{scanner_id}/validate")
    async def validate_scanner(
        scanner_id: str,
        request: Request,
    ) -> dict[str, Any]:
        """Validate a scanner configuration against provider capabilities."""
        from app.scanner.models import validate_scanner_capability

        db: DatabaseManager = request.app.state.db
        config = await db.get_scanner_config(scanner_id)
        if config is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Scanner '{scanner_id}' not found",
            )

        is_valid, reason, cond_status = validate_scanner_capability(config)
        return {
            "scanner_id": scanner_id,
            "valid": is_valid,
            "status": cond_status.value,
            "reason": reason,
        }

    @router.post("/scanners/{scanner_id}/start")
    async def start_scanner(
        scanner_id: str,
        request: Request,
    ) -> dict[str, Any]:
        """Start a declarative scanner runtime."""
        import dataclasses
        db: DatabaseManager = request.app.state.db
        scanner_manager = getattr(request.app.state, "scanner_manager", None)
        if scanner_manager is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Scanner runtime manager is not available",
            )

        config = await db.get_scanner_config(scanner_id)
        if config is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Scanner '{scanner_id}' not found",
            )

        status_result = await scanner_manager.start_scanner(config)
        return dataclasses.asdict(status_result)

    @router.post("/scanners/{scanner_id}/stop")
    async def stop_scanner(
        scanner_id: str,
        request: Request,
    ) -> dict[str, Any]:
        """Stop an active scanner runtime."""
        import dataclasses
        scanner_manager = getattr(request.app.state, "scanner_manager", None)
        if scanner_manager is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Scanner runtime manager is not available",
            )

        status_result = await scanner_manager.stop_scanner(scanner_id)
        if status_result is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Scanner '{scanner_id}' is not running or not found",
            )
        return dataclasses.asdict(status_result)

    @router.get("/scanners/runtime/statuses")
    async def list_scanner_runtime_statuses(
        request: Request,
    ) -> list[dict[str, Any]]:
        """List live runtime statuses for all active scanners in the runtime manager."""
        import dataclasses
        scanner_manager = getattr(request.app.state, "scanner_manager", None)
        if scanner_manager is None:
            return []
        statuses = scanner_manager.list_runtime_statuses()
        return [dataclasses.asdict(s) for s in statuses]

    @router.get("/scanners/{scanner_id}/status")
    async def get_scanner_status(
        scanner_id: str,
        request: Request,
    ) -> dict[str, Any]:
        """Retrieve live runtime status for a scanner."""
        import dataclasses
        from app.scanner.models import ScannerState

        db: DatabaseManager = request.app.state.db
        scanner_manager = getattr(request.app.state, "scanner_manager", None)

        if scanner_manager is not None:
            st = scanner_manager.get_scanner_status(scanner_id)
            if st is not None:
                return dataclasses.asdict(st)

        # If not active in manager, check if exists in DB
        config = await db.get_scanner_config(scanner_id)
        if config is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Scanner '{scanner_id}' not found",
            )

        return {
            "scanner_id": config.id,
            "name": config.name,
            "state": ScannerState.STOPPED.value,
            "provider": config.provider.value,
            "product_type": config.product_type.value,
            "instruments": config.instruments,
            "active_leases": [],
            "state_reason": "Not started",
            "last_error": None,
            "started_at": None,
            "stopped_at": None,
            "evaluation_count": 0,
            "trigger_count": 0,
        }

    # =========================================================================
    # Phase 6 Unified Alert Engine Endpoints (ISTS-6.4)
    # =========================================================================

    @router.get("/alerts")
    async def list_alerts(
        request: Request,
        instrument_id: str | None = None,
        severity: str | None = None,
        category: str | None = None,
        source_type: str | None = None,
        status: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> dict[str, Any]:
        """List and filter unified alert events with bounded pagination."""
        db: DatabaseManager = request.app.state.db
        alerts = await db.query_alert_events(
            instrument_id=instrument_id,
            severity=severity,
            category=category,
            source_type=source_type,
            lifecycle_state=status,
            limit=limit,
            offset=offset,
        )
        return {
            "alerts": alerts,
            "count": len(alerts),
            "limit": max(1, min(limit, 500)),
            "offset": max(0, offset),
        }

    @router.get("/alerts/stats")
    async def get_alert_statistics(request: Request) -> dict[str, Any]:
        """Retrieve aggregated alert statistics."""
        db: DatabaseManager = request.app.state.db
        return await db.get_alert_stats()

    @router.get("/alerts/{alert_id}")
    async def get_alert(alert_id: str, request: Request) -> dict[str, Any]:
        """Retrieve a specific alert by ID."""
        db: DatabaseManager = request.app.state.db
        alert = await db.get_alert_event(alert_id)
        if alert is None:
            raise HTTPException(
                status_code=404,
                detail=f"Alert '{alert_id}' not found",
            )
        return alert

    @router.post("/alerts/{alert_id}/acknowledge")
    async def acknowledge_alert(alert_id: str, request: Request) -> dict[str, Any]:
        """Acknowledge an alert."""
        db: DatabaseManager = request.app.state.db
        alert_engine = getattr(request.app.state, "alert_engine", None)

        existing = await db.get_alert_event(alert_id)
        if existing is None:
            raise HTTPException(
                status_code=404,
                detail=f"Alert '{alert_id}' not found",
            )

        if alert_engine is not None:
            await alert_engine.acknowledge_alert(alert_id)
        else:
            now_ms = int(time.time() * 1000)
            await db.update_alert_status(alert_id, "ACKNOWLEDGED", now_ms)

        updated = await db.get_alert_event(alert_id)
        return {"acknowledged": True, "alert": updated}

    @router.post("/alerts/{alert_id}/dismiss")
    async def dismiss_alert(alert_id: str, request: Request) -> dict[str, Any]:
        """Dismiss an alert."""
        db: DatabaseManager = request.app.state.db
        alert_engine = getattr(request.app.state, "alert_engine", None)

        existing = await db.get_alert_event(alert_id)
        if existing is None:
            raise HTTPException(
                status_code=404,
                detail=f"Alert '{alert_id}' not found",
            )

        if alert_engine is not None:
            await alert_engine.dismiss_alert(alert_id)
        else:
            now_ms = int(time.time() * 1000)
            await db.update_alert_status(alert_id, "DISMISSED", now_ms)

        updated = await db.get_alert_event(alert_id)
        return {"dismissed": True, "alert": updated}

    @router.post("/alerts")
    async def ingest_alert(request: Request) -> dict[str, Any]:
        """Ingest and dispatch an alert event through the unified alert engine."""
        from app.scanner.alert_models import AlertEvent
        from pydantic import ValidationError

        try:
            payload = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid JSON body")

        try:
            event = AlertEvent.model_validate(payload)
        except ValidationError as err:
            raise HTTPException(status_code=422, detail=err.errors())
        except ValueError as err:
            raise HTTPException(status_code=400, detail=str(err))

        alert_engine = getattr(request.app.state, "alert_engine", None)
        if alert_engine is not None:
            accepted, processed, reason = await alert_engine.ingest_event(event)
            if not accepted:
                return {"accepted": False, "reason": reason}
            return {"accepted": True, "alert": processed.to_dict()}
        else:
            db: DatabaseManager = request.app.state.db
            await db.insert_alert_event(event)
            return {"accepted": True, "alert": event.to_dict()}

    @router.get("/scripts")
    async def list_python_scripts(request: Request) -> dict[str, Any]:
        """List built-in starter templates and saved custom Python scripts."""
        from app.scripting import BUILTIN_PYTHON_SCRIPTS

        db: DatabaseManager = request.app.state.db
        stored = await db.get_setting("python_studio_scripts")
        custom_scripts = (
            stored.get("value", {}).get("scripts", [])
            if stored and isinstance(stored.get("value"), dict)
            else []
        )
        return {
            "templates": BUILTIN_PYTHON_SCRIPTS,
            "scripts": custom_scripts if isinstance(custom_scripts, list) else [],
        }

    @router.post("/scripts")
    async def save_python_script(request: Request) -> dict[str, Any]:
        """Save or update a custom Python indicator/strategy script in SQLite."""
        import uuid

        try:
            payload = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid JSON body")
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="Payload must be a JSON object")

        name = str(payload.get("name") or "").strip()[:80]
        code = str(payload.get("code") or "")
        if not name or not code.strip():
            raise HTTPException(status_code=400, detail="Both script name and Python code are required")

        mode = "backtest" if str(payload.get("mode") or "").lower() == "backtest" else "indicator"
        overlay = bool(payload.get("overlay", True))
        description = str(payload.get("description") or "").strip()[:240]
        script_id = str(payload.get("id") or "").strip()[:64] or f"py_{uuid.uuid4().hex[:10]}"
        if script_id.startswith("tpl_"):
            script_id = f"py_{uuid.uuid4().hex[:10]}"

        db: DatabaseManager = request.app.state.db
        stored = await db.get_setting("python_studio_scripts")
        existing: list[dict[str, Any]] = (
            list(stored.get("value", {}).get("scripts", []))
            if stored and isinstance(stored.get("value"), dict) and isinstance(stored.get("value", {}).get("scripts"), list)
            else []
        )

        record = {
            "id": script_id,
            "name": name,
            "mode": mode,
            "overlay": overlay,
            "description": description,
            "code": code,
            "builtin": False,
            "updatedAt": datetime.now(timezone.utc).isoformat(),
        }
        updated_list = [s for s in existing if str(s.get("id")) != script_id]
        updated_list.insert(0, record)
        await db.upsert_setting(
            "python_studio_scripts",
            {"scripts": updated_list[:100]},
            category="scripts",
        )
        return {"ok": True, "script": record, "scripts": updated_list[:100]}

    @router.delete("/scripts/{script_id}")
    async def delete_python_script(script_id: str, request: Request) -> dict[str, Any]:
        """Delete a saved custom Python script by id."""
        db: DatabaseManager = request.app.state.db
        stored = await db.get_setting("python_studio_scripts")
        existing: list[dict[str, Any]] = (
            list(stored.get("value", {}).get("scripts", []))
            if stored and isinstance(stored.get("value"), dict) and isinstance(stored.get("value", {}).get("scripts"), list)
            else []
        )
        next_list = [s for s in existing if str(s.get("id")) != script_id]
        await db.upsert_setting(
            "python_studio_scripts",
            {"scripts": next_list},
            category="scripts",
        )
        return {"ok": True, "deletedId": script_id, "scripts": next_list}

    @router.post("/scripts/run")
    async def run_python_script_endpoint(request: Request) -> dict[str, Any]:
        """Execute a custom Python indicator or strategy backtest safely inside the sandbox."""
        from app.db import parse_timeframe
        from app.scripting import PythonScriptExecutionError, execute_python_script

        try:
            payload = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid JSON body")
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="Payload must be a JSON object")

        code = str(payload.get("code") or "")
        symbol = str(payload.get("symbol") or "BTCUSDT")[:32]
        timeframe = str(payload.get("timeframe") or "1h")[:16]
        mode = "backtest" if str(payload.get("mode") or "").lower() == "backtest" else "indicator"
        initial_capital = float(payload.get("initialCapital") or 100_000.0)
        fee_bps = float(payload.get("feeBps") if payload.get("feeBps") is not None else 4.0)
        slippage_bps = float(payload.get("slippageBps") if payload.get("slippageBps") is not None else 2.0)

        raw_lookback_days = payload.get("lookbackDays")
        raw_start_ms = payload.get("startTimeMs")
        raw_end_ms = payload.get("endTimeMs")

        has_range_request = (
            raw_start_ms is not None
            or raw_end_ms is not None
            or (raw_lookback_days is not None and float(raw_lookback_days or 0) > 0)
        )

        candles = payload.get("candles")
        if has_range_request:
            now_ms = int(time.time() * 1000)
            end_ms = int(raw_end_ms) if raw_end_ms is not None else now_ms
            if raw_start_ms is not None:
                start_ms = int(raw_start_ms)
            else:
                days = max(0.25, min(3650.0, float(raw_lookback_days or 30)))
                start_ms = end_ms - int(days * 86_400_000)
            if start_ms > end_ms:
                start_ms, end_ms = end_ms, start_ms

            try:
                tf_ms = max(1_000, int(parse_timeframe(timeframe)[0]))
            except Exception:
                tf_ms = 3_600_000
            est_bars = max(500, min(25_000, int((end_ms - start_ms) / tf_ms) + 25))

            db: DatabaseManager = request.app.state.db
            cache = request.app.state.market_cache
            market_service: MarketDataService = request.app.state.market_service
            target_id = str(payload.get("instrumentId") or symbol).strip()
            try:
                res_candles = await market_service.get_or_backfill_candles(
                    db=db,
                    cache=cache,
                    identifier=target_id,
                    timeframe=timeframe,
                    limit=est_bars,
                    start_time_ms=start_ms,
                    end_time_ms=end_ms,
                    auto_backfill=True,
                )
                fetched = res_candles.get("candles", []) if isinstance(res_candles, dict) else []
                candles = [
                    c
                    for c in fetched
                    if start_ms <= int(c.get("openTimeMs", c.get("open_time_ms", 0)) or 0) <= end_ms
                ]
            except Exception:
                candles = []

        if not isinstance(candles, list) or len(candles) == 0:
            db: DatabaseManager = request.app.state.db
            instrument_id = payload.get("instrumentId")
            try:
                candles = await db.get_candles(
                    str(instrument_id or symbol),
                    timeframe,
                    limit=2000,
                )
            except Exception:
                candles = []

        # Enrich candles with exact footprint delta when recorded in memory
        market_service_opt = getattr(request.app.state, "market_service", None)
        fp_engine = getattr(market_service_opt, "footprint_engine", None)
        if fp_engine is not None and isinstance(candles, list) and candles:
            try:
                target_fp_id = str(payload.get("instrumentId") or symbol)
                fp_list = fp_engine.get_candles(instrument_id=target_fp_id, timeframe=timeframe)
                if fp_list:
                    fp_delta_map = {
                        int(fp.get("candleOpenMs") or 0): float(fp.get("candleDelta") or 0.0)
                        for fp in fp_list
                    }
                    enriched = []
                    for c in candles:
                        t_ms = int(c.get("openTimeMs", c.get("open_time_ms", 0)) or 0)
                        if t_ms in fp_delta_map:
                            c_copy = dict(c)
                            c_copy["delta"] = fp_delta_map[t_ms]
                            enriched.append(c_copy)
                        else:
                            enriched.append(c)
                    candles = enriched
            except Exception:
                pass

        try:
            return execute_python_script(
                code=code,
                candles=candles if isinstance(candles, list) else [],
                symbol=symbol,
                timeframe=timeframe,
                mode=mode,
                initial_capital=initial_capital,
                fee_bps=fee_bps,
                slippage_bps=slippage_bps,
            )
        except PythonScriptExecutionError as err:
            return {
                "ok": False,
                "error": str(err),
                "symbol": symbol,
                "timeframe": timeframe,
                "candleCount": len(candles) if isinstance(candles, list) else 0,
                "plots": [],
                "markers": [],
                "logs": [],
                "backtest": None,
            }

    @router.get("/ai/config")
    async def get_ai_config(request: Request) -> dict[str, Any]:
        """Return Gemini AI config status without exposing the raw API key."""
        from app.ai import DEFAULT_GEMINI_MODEL, SUPPORTED_GEMINI_MODELS, mask_api_key

        db: DatabaseManager = request.app.state.db
        stored = await db.get_setting("gemini_ai_config")
        val = stored.get("value", {}) if stored and isinstance(stored.get("value"), dict) else {}
        raw_key = str(val.get("apiKey") or "").strip()
        return {
            "hasApiKey": bool(raw_key),
            "maskedKey": mask_api_key(raw_key),
            "model": str(val.get("model") or DEFAULT_GEMINI_MODEL),
            "defaultMode": "api" if val.get("defaultMode") == "api" else "normal",
            "supportedModels": list(SUPPORTED_GEMINI_MODELS),
        }

    @router.post("/ai/config")
    async def save_ai_config(request: Request) -> dict[str, Any]:
        """Persist Gemini AI API key and preferred mode in SQLite settings."""
        from app.ai import DEFAULT_GEMINI_MODEL, SUPPORTED_GEMINI_MODELS, mask_api_key

        try:
            payload = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid JSON body")
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="Payload must be a JSON object")

        db: DatabaseManager = request.app.state.db
        stored = await db.get_setting("gemini_ai_config")
        prev = stored.get("value", {}) if stored and isinstance(stored.get("value"), dict) else {}

        next_key = str(prev.get("apiKey") or "").strip()
        if payload.get("clearApiKey") is True:
            next_key = ""
        elif "apiKey" in payload and payload["apiKey"] is not None:
            candidate = str(payload["apiKey"]).strip()
            if candidate:
                next_key = candidate

        req_model = str(payload.get("model") or prev.get("model") or DEFAULT_GEMINI_MODEL)
        safe_model = req_model if req_model in SUPPORTED_GEMINI_MODELS else DEFAULT_GEMINI_MODEL
        req_mode = str(payload.get("defaultMode") or prev.get("defaultMode") or ("api" if next_key else "normal")).lower()
        safe_mode = "api" if req_mode == "api" else "normal"

        await db.upsert_setting(
            "gemini_ai_config",
            {"apiKey": next_key, "model": safe_model, "defaultMode": safe_mode},
            category="ai",
        )
        return {
            "ok": True,
            "hasApiKey": bool(next_key),
            "maskedKey": mask_api_key(next_key),
            "model": safe_model,
            "defaultMode": safe_mode,
            "supportedModels": list(SUPPORTED_GEMINI_MODELS),
        }

    @router.post("/ai/chat")
    async def chat_ai_assistant(request: Request) -> dict[str, Any]:
        """Chat with Insiderview Gemini AI Assistant in API or Normal (zero-key) mode."""
        from app.ai import DEFAULT_GEMINI_MODEL, chat_with_gemini_assistant

        try:
            payload = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid JSON body")
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="Payload must be a JSON object")

        db: DatabaseManager = request.app.state.db
        stored = await db.get_setting("gemini_ai_config")
        val = stored.get("value", {}) if stored and isinstance(stored.get("value"), dict) else {}
        stored_key = str(val.get("apiKey") or "").strip()
        override_key = str(payload.get("apiKey") or "").strip()
        effective_key = override_key or stored_key
        model = str(payload.get("model") or val.get("model") or DEFAULT_GEMINI_MODEL)
        mode = str(payload.get("mode") or val.get("defaultMode") or "auto")

        return await chat_with_gemini_assistant(
            message=str(payload.get("message") or ""),
            mode=mode,
            api_key=effective_key,
            model=model,
            history=payload.get("history") if isinstance(payload.get("history"), list) else [],
            chart_context=payload.get("chartContext") if isinstance(payload.get("chartContext"), dict) else {},
        )

    return router
