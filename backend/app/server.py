"""FastAPI Application Factory, Security Middleware, REST & WebSocket Mounts."""

from __future__ import annotations

import asyncio
import ctypes
import time
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request, status
from fastapi.responses import JSONResponse

from app.api import create_api_router
from app.auth import LocalSQLiteAuthProvider
from app.config import BackendSettings
from app.db import DatabaseManager
from app.diagnostics import configure_logging, log_event
from app.market_data import BoundedMarketCache, MarketDataService
from app.market_data.binance.dns_fallback import install_binance_dns_fallback
from app.market_data.stream_leases import StreamLeaseManager
from app.scanner.runtime import ScannerRuntimeManager
from app.ws import WebSocketConnectionManager, create_ws_router


def _is_windows_process_alive(pid: int) -> bool:
    """Return True if a Windows process with the given PID is still running."""
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    STILL_ACTIVE = 259
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return False
    try:
        exit_code = ctypes.c_ulong()
        if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
            return exit_code.value == STILL_ACTIVE
        return False
    finally:
        kernel32.CloseHandle(handle)


async def _parent_watchdog_loop(parent_pid: int) -> None:
    """Monitor parent Electron PID and trigger graceful exit if orphaned."""
    import os
    import signal

    while True:
        await asyncio.sleep(2.0)
        if not _is_windows_process_alive(parent_pid):
            log_event(
                "parent_process_lost",
                f"Parent Electron process {parent_pid} terminated; shutting down backend sidecar.",
                details={"parent_pid": parent_pid},
            )
            os.kill(os.getpid(), signal.SIGTERM)
            return


async def _footprint_retention_loop(
    db_manager: DatabaseManager,
    interval_sec: float = 3600.0,
    candle_retention_days: int = 90,
    initial_delay_sec: float = 0.0,
) -> None:
    """Apply configured candle, footprint, heatmap, and large-order retention policies."""
    if initial_delay_sec > 0:
        await asyncio.sleep(initial_delay_sec)

    while True:
        for job_name, prune in (
            ("candles", lambda: db_manager.prune_candle_retention(retention_days=candle_retention_days)),
            ("footprint", db_manager.prune_footprint_retention),
            ("heatmap", db_manager.prune_expired_heatmap_snapshots),
            ("large-order", db_manager.prune_expired_large_order_events),
            ("alerts", lambda: db_manager.prune_expired_alerts(retention_hours=72)),
        ):
            try:
                await prune()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log_event(
                    "market_data_retention_error",
                    f"Background {job_name} retention pruning failed: {exc}",
                    level=30,
                )
        await asyncio.sleep(interval_sec)


def create_app(settings: BackendSettings | None = None) -> FastAPI:
    """Construct the FastAPI application with lifespan, auth guard, WS hub, and SQLite WAL manager."""
    resolved_settings = settings or BackendSettings()
    resolved_settings.ensure_directories()
    configure_logging(resolved_settings.logs_dir)
    install_binance_dns_fallback()

    if not resolved_settings.session_token:
        raise ValueError("INSIDERVIEW_SESSION_TOKEN must be provided to start the backend")

    db_manager = DatabaseManager(resolved_settings.db_path)
    auth_provider = LocalSQLiteAuthProvider(db_manager)
    ws_manager = WebSocketConnectionManager()
    market_cache = BoundedMarketCache()
    from app.market_data.heatmap_store import HeatmapSnapshotCollector
    heatmap_collector = HeatmapSnapshotCollector()
    market_service = MarketDataService(heatmap_collector=heatmap_collector)
    lease_manager = StreamLeaseManager()
    from app.scanner.alert_engine import UnifiedAlertEngine
    alert_engine = UnifiedAlertEngine(db_manager=db_manager, ws_manager=ws_manager)
    scanner_manager = ScannerRuntimeManager(lease_manager, alert_engine=alert_engine)
    started_at = time.time()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        import os

        log_event(
            "backend_startup",
            "Starting Insiderview FastAPI backend sidecar",
            details={
                "host": resolved_settings.host,
                "port": resolved_settings.port,
                "db_path": str(resolved_settings.db_path),
                "parent_pid": resolved_settings.parent_pid,
            },
        )
        await db_manager.initialize()
        await market_service.load_saved_exness_config(db_manager)
        await market_service.load_saved_fyers_config(db_manager)
        market_service.bind_runtime(
            db=db_manager,
            cache=market_cache,
            ws_manager=ws_manager,
        )
        discovery_task: asyncio.Task[None] | None = None
        if os.environ.get("INSIDERVIEW_AUTO_DISCOVER") == "1":
            async def _bg_discovery() -> None:
                try:
                    await market_service.refresh_coindcx_catalog(db_manager)
                    await db_manager.sync_exness_catalog()
                    await db_manager.sync_binance_catalog()
                    await db_manager.sync_fyers_catalog()
                except Exception as exc:
                    log_event("discovery_warning", f"Background catalog sync non-critical warning: {exc}")
            discovery_task = asyncio.create_task(_bg_discovery())
        watchdog_task: asyncio.Task[None] | None = None
        if resolved_settings.parent_pid is not None and resolved_settings.parent_pid > 0:
            watchdog_task = asyncio.create_task(_parent_watchdog_loop(resolved_settings.parent_pid))
        retention_task = asyncio.create_task(
            _footprint_retention_loop(
                db_manager,
                candle_retention_days=resolved_settings.candle_retention_days,
                initial_delay_sec=10.0,
            )
        )
        try:
            yield
        finally:
            retention_task.cancel()
            background_tasks = [retention_task]
            if watchdog_task is not None:
                watchdog_task.cancel()
                background_tasks.append(watchdog_task)
            if discovery_task is not None:
                discovery_task.cancel()
                background_tasks.append(discovery_task)
            await asyncio.gather(*background_tasks, return_exceptions=True)
            await scanner_manager.shutdown()
            await market_service.stop_live_streams()
            await db_manager.close()
            log_event("backend_shutdown", "Insiderview FastAPI backend shut down cleanly")

    app = FastAPI(
        title=resolved_settings.app_name,
        version=resolved_settings.app_version,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    app.state.settings = resolved_settings
    app.state.db = db_manager
    app.state.auth_provider = auth_provider
    app.state.ws_manager = ws_manager
    app.state.market_cache = market_cache
    app.state.market_service = market_service
    app.state.lease_manager = lease_manager
    app.state.scanner_manager = scanner_manager
    app.state.alert_engine = alert_engine
    app.state.started_at = started_at

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        log_event(
            "unexpected_exception",
            f"Unhandled exception on {request.method} {request.url.path}: {exc}",
            level=40,
            details={"path": request.url.path, "method": request.method},
            exc_info=True,
        )
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"detail": "Internal server error"},
        )

    app.include_router(create_api_router())
    app.include_router(create_ws_router())

    return app
