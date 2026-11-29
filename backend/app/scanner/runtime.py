"""Declarative Scanner Runtime Orchestrator and Lifecycle Manager (ISTS-6.2).

Enforces:
- Idempotent state machine: STOPPED -> VALIDATING -> STARTING -> RUNNING / WAITING_FOR_DATA / PENDING_LIMITS / UNSUPPORTED / ERROR -> STOPPING -> STOPPED.
- Shared stream lease acquisition on start and deterministic release on stop/failure.
- Protection against unsupported conditions entering RUNNING (pending ISTS-6.3 detection algorithms).
- Controlled bounded execution without spawning unbounded asyncio tasks.
- Clean graceful teardown during application shutdown.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timezone
import time
from typing import Any, Callable, Coroutine

from app.diagnostics import log_event
from app.market_data.stream_leases import StreamLeaseManager
from app.scanner.big_executed_order import BigExecutedOrderEngine, BigOrderDetectionEvent
from app.scanner.liquidity_wall_engine import RestingLiquidityWallEngine, LiquidityWallEvent
from app.scanner.models import (
    ConditionStatus,
    ConditionType,
    ScannerConfig,
    ScannerState,
    validate_scanner_capability,
)


@dataclass
class ScannerRuntimeStatus:
    scanner_id: str
    name: str
    state: ScannerState
    provider: str
    product_type: str
    instruments: list[str]
    active_leases: list[str] = field(default_factory=list)
    state_reason: str | None = None
    last_error: str | None = None
    started_at: str | None = None
    stopped_at: str | None = None
    evaluation_count: int = 0
    trigger_count: int = 0


class ScannerRuntime:
    """Manages the execution lifecycle of a single declarative scanner configuration."""

    def __init__(
        self,
        config: ScannerConfig,
        lease_manager: StreamLeaseManager,
        *,
        db_manager: Any | None = None,
        alert_engine: Any | None = None,
        clock_fn: Callable[[], float] | None = None,
        has_provider_data_fn: Callable[[str, str, str], bool] | None = None,
        are_limits_resolved_fn: Callable[[str], bool] | None = None,
    ) -> None:
        self.config = config
        self.lease_manager = lease_manager
        self.db_manager = db_manager
        self.alert_engine = alert_engine
        self._clock_fn = clock_fn or time.monotonic
        self._has_provider_data_fn = has_provider_data_fn
        self._are_limits_resolved_fn = are_limits_resolved_fn
        self._state: ScannerState = ScannerState.STOPPED
        self._state_reason: str | None = None
        self._last_error: str | None = None
        self._started_at: str | None = None
        self._stopped_at: str | None = None
        self._active_leases: list[str] = []
        self._loop_task: asyncio.Task[None] | None = None
        self._lock = asyncio.Lock()
        self._evaluation_count: int = 0
        self._trigger_count: int = 0

        # Initialize engines if respective conditions are configured and provider is crypto
        self.big_order_engine: BigExecutedOrderEngine | None = None
        self.liquidity_wall_engine: RestingLiquidityWallEngine | None = None

        if self.config.provider.value != "EXNESS":
            has_big_trade = any(c.type == ConditionType.BIG_TRADE for c in self.config.conditions)
            if has_big_trade:
                self.big_order_engine = BigExecutedOrderEngine(
                    scanner_id=self.config.id,
                    config=self.config,
                    db_manager=self.db_manager,
                )

            has_wall = any(c.type == ConditionType.LIQUIDITY_WALL for c in self.config.conditions)
            if has_wall:
                self.liquidity_wall_engine = RestingLiquidityWallEngine(
                    scanner_id=self.config.id,
                    config=self.config,
                    db_manager=self.db_manager,
                    clock_fn=self._clock_fn,
                )

    @property
    def scanner_id(self) -> str:
        return self.config.id

    @property
    def state(self) -> ScannerState:
        return self._state

    def get_status(self) -> ScannerRuntimeStatus:
        return ScannerRuntimeStatus(
            scanner_id=self.config.id,
            name=self.config.name,
            state=self._state,
            provider=self.config.provider.value,
            product_type=self.config.product_type.value,
            instruments=list(self.config.instruments),
            active_leases=list(self._active_leases),
            state_reason=self._state_reason,
            last_error=self._last_error,
            started_at=self._started_at,
            stopped_at=self._stopped_at,
            evaluation_count=self._evaluation_count,
            trigger_count=self._trigger_count,
        )

    async def start(self) -> ScannerRuntimeStatus:
        """Start the scanner runtime.
        
        Transitions:
        STOPPED -> VALIDATING -> STARTING -> (RUNNING | WAITING_FOR_DATA | PENDING_LIMITS | UNSUPPORTED | ERROR)
        """
        async with self._lock:
            # Idempotency check: if already running or in-flight, return current status
            if self._state in (
                ScannerState.STARTING,
                ScannerState.RUNNING,
                ScannerState.WAITING_FOR_DATA,
                ScannerState.PENDING_LIMITS,
            ):
                return self.get_status()

            self._state = ScannerState.VALIDATING
            self._state_reason = "Validating provider capabilities and condition models"

            # 1. Capability & Engine Validation
            is_valid, reason, condition_status = validate_scanner_capability(self.config)
            if not is_valid or condition_status == ConditionStatus.NOT_SUPPORTED:
                self._state = ScannerState.UNSUPPORTED
                self._state_reason = reason or "Scanner configuration is not supported by provider"
                log_event(
                    "scanner_start_unsupported",
                    f"Scanner {self.scanner_id} unsupported: {self._state_reason}",
                    level=30,
                    details={"scanner_id": self.scanner_id, "reason": self._state_reason},
                )
                return self.get_status()

            if condition_status == ConditionStatus.PENDING_ENGINE:
                # Requirement: Unsupported / pending condition engine cannot enter RUNNING
                self._state = ScannerState.UNSUPPORTED
                self._state_reason = reason or "Condition engine pending implementation (ISTS-6.3)"
                return self.get_status()

            # 2. Check limits resolution (e.g. Exness dynamic rate limits)
            if self._are_limits_resolved_fn is not None:
                if not self._are_limits_resolved_fn(self.config.provider.value):
                    self._state = ScannerState.PENDING_LIMITS
                    self._state_reason = "Waiting for provider rate-limit resolution"
                    return self.get_status()

            # 3. Transition to STARTING & Acquire Leases
            self._state = ScannerState.STARTING
            self._state_reason = "Acquiring shared market-data stream leases"
            self._started_at = datetime.now(timezone.utc).isoformat()
            self._last_error = None

            try:
                for symbol in self.config.instruments:
                    channel = "QUOTES"
                    if self.config.provider.value != "EXNESS":
                        # Check if trade or orderbook condition
                        has_trades = any(
                            c.type == ConditionType.BIG_TRADE for c in self.config.conditions
                        )
                        has_ob = any(
                            c.type == ConditionType.LIQUIDITY_WALL for c in self.config.conditions
                        )
                        if has_trades:
                            channel = "TRADES"
                        elif has_ob:
                            channel = "DEPTH"

                    res = await self.lease_manager.acquire(
                        owner_id=f"scanner:{self.scanner_id}",
                        provider=self.config.provider.value,
                        product_type=self.config.product_type.value,
                        symbol=symbol,
                        channel=channel,
                    )
                    if not res.success:
                        raise RuntimeError(f"Failed to acquire lease for stream {res.stream_key}: {res.error}")
                    if res.stream_key not in self._active_leases:
                        self._active_leases.append(res.stream_key)

                # 4. Check whether provider data is available yet
                has_data = True
                if self._has_provider_data_fn is not None:
                    has_data = all(
                        self._has_provider_data_fn(
                            self.config.provider.value,
                            self.config.product_type.value,
                            sym,
                        )
                        for sym in self.config.instruments
                    )

                if not has_data:
                    self._state = ScannerState.WAITING_FOR_DATA
                    self._state_reason = "Connected to streams; waiting for initial tick data"
                else:
                    self._state = ScannerState.RUNNING
                    self._state_reason = "Actively monitoring live streams"

                # Start worker task for runtime monitoring
                self._loop_task = asyncio.create_task(self._runtime_loop())

            except Exception as exc:
                self._state = ScannerState.ERROR
                self._state_reason = f"Startup failed: {exc}"
                self._last_error = str(exc)
                log_event(
                    "scanner_runtime_error",
                    f"Scanner {self.scanner_id} error on startup: {exc}",
                    level=40,
                    details={"scanner_id": self.scanner_id},
                    exc_info=True,
                )
                # Cleanup acquired leases on failure
                await self._cleanup_leases()
                return self.get_status()

            return self.get_status()

    async def _runtime_loop(self) -> None:
        """Background loop monitoring data availability and condition dispatch."""
        try:
            while True:
                await asyncio.sleep(1.0)
                # If was WAITING_FOR_DATA, check if data has now arrived
                if self._state == ScannerState.WAITING_FOR_DATA:
                    if self._has_provider_data_fn is not None:
                        has_data = all(
                            self._has_provider_data_fn(
                                self.config.provider.value,
                                self.config.product_type.value,
                                sym,
                            )
                            for sym in self.config.instruments
                        )
                        if has_data:
                            self._state = ScannerState.RUNNING
                            self._state_reason = "Data arrived; actively monitoring live streams"
        except asyncio.CancelledError:
            pass

    async def _cleanup_leases(self) -> None:
        owner_id = f"scanner:{self.scanner_id}"
        await self.lease_manager.release_all(owner_id)
        self._active_leases.clear()

    async def ingest_trade(self, trade: Any) -> list[BigOrderDetectionEvent]:
        """Ingest trade through the BigExecutedOrderEngine if active."""
        if self._state not in (ScannerState.RUNNING, ScannerState.WAITING_FOR_DATA):
            return []
        self._evaluation_count += 1
        if self.big_order_engine is None:
            return []
        events = self.big_order_engine.process_trade(trade)
        if events:
            self._trigger_count += len(events)
            if self.db_manager is not None:
                try:
                    records = [e.to_db_record() for e in events]
                    await self.db_manager.insert_large_order_events(records)
                except Exception as exc:
                    log_event("scanner_persist_large_order_error", f"Error persisting large order: {exc}", level=30)
            if self.alert_engine is not None and self.config.evaluation_config.notify_on_trigger:
                for ev in events:
                    try:
                        alert_ev = ev.to_alert_event()
                        await self.alert_engine.ingest_event(
                            alert_ev,
                            cooldown_ms=self.config.evaluation_config.cooldown_ms,
                        )
                    except Exception as exc:
                        log_event("scanner_alert_dispatch_error", f"Error dispatching big trade alert: {exc}", level=30)
        return events

    async def ingest_orderbook(
        self,
        symbol: str,
        bids: list[tuple[float, float]],
        asks: list[tuple[float, float]],
        sequence_vs: int,
        timestamp_ms: int,
        generation: int = 1,
    ) -> list[LiquidityWallEvent]:
        """Ingest orderbook depth through the RestingLiquidityWallEngine if active."""
        if self._state not in (ScannerState.RUNNING, ScannerState.WAITING_FOR_DATA):
            return []
        self._evaluation_count += 1
        if self.liquidity_wall_engine is None:
            return []
        events = self.liquidity_wall_engine.process_orderbook_snapshot(
            symbol=symbol,
            bids=bids,
            asks=asks,
            sequence_vs=sequence_vs,
            timestamp_ms=timestamp_ms,
            generation=generation,
        )
        if events:
            self._trigger_count += len(events)
            if self.db_manager is not None:
                try:
                    records = [e.to_db_record() for e in events]
                    await self.db_manager.insert_large_order_events(records)
                except Exception as exc:
                    log_event("scanner_persist_wall_error", f"Error persisting wall event: {exc}", level=30)
            if self.alert_engine is not None and self.config.evaluation_config.notify_on_trigger:
                for ev in events:
                    try:
                        alert_ev = ev.to_alert_event()
                        await self.alert_engine.ingest_event(
                            alert_ev,
                            cooldown_ms=self.config.evaluation_config.cooldown_ms,
                        )
                    except Exception as exc:
                        log_event("scanner_wall_alert_dispatch_error", f"Error dispatching wall alert: {exc}", level=30)
        return events

    async def stop(self) -> ScannerRuntimeStatus:
        """Stop scanner runtime and release all stream leases."""
        async with self._lock:
            if self._state == ScannerState.STOPPED:
                return self.get_status()

            self._state = ScannerState.STOPPING
            self._state_reason = "Releasing stream leases and stopping runtime task"

            if self._loop_task is not None and not self._loop_task.done():
                self._loop_task.cancel()
                try:
                    await self._loop_task
                except (asyncio.CancelledError, Exception):
                    pass
                self._loop_task = None

            await self._cleanup_leases()

            self._state = ScannerState.STOPPED
            self._state_reason = "Scanner stopped"
            self._stopped_at = datetime.now(timezone.utc).isoformat()
            return self.get_status()


class ScannerRuntimeManager:
    """Manages active scanner runtimes across the application lifespan."""

    def __init__(
        self,
        lease_manager: StreamLeaseManager | None = None,
        alert_engine: Any | None = None,
    ) -> None:
        self.lease_manager = lease_manager or StreamLeaseManager()
        self.alert_engine = alert_engine
        self._runtimes: dict[str, ScannerRuntime] = {}
        self._lock = asyncio.Lock()

    async def get_or_create_runtime(
        self,
        config: ScannerConfig,
        *,
        has_provider_data_fn: Callable[[str, str, str], bool] | None = None,
        are_limits_resolved_fn: Callable[[str], bool] | None = None,
    ) -> ScannerRuntime:
        async with self._lock:
            runtime = self._runtimes.get(config.id)
            if runtime is None:
                runtime = ScannerRuntime(
                    config=config,
                    lease_manager=self.lease_manager,
                    alert_engine=self.alert_engine,
                    has_provider_data_fn=has_provider_data_fn,
                    are_limits_resolved_fn=are_limits_resolved_fn,
                )
                self._runtimes[config.id] = runtime
            else:
                runtime.config = config
            return runtime

    async def start_scanner(
        self,
        config: ScannerConfig,
        *,
        has_provider_data_fn: Callable[[str, str, str], bool] | None = None,
        are_limits_resolved_fn: Callable[[str], bool] | None = None,
    ) -> ScannerRuntimeStatus:
        runtime = await self.get_or_create_runtime(
            config,
            has_provider_data_fn=has_provider_data_fn,
            are_limits_resolved_fn=are_limits_resolved_fn,
        )
        return await runtime.start()

    async def stop_scanner(self, scanner_id: str) -> ScannerRuntimeStatus | None:
        async with self._lock:
            runtime = self._runtimes.get(scanner_id)
        if runtime is None:
            return None
        return await runtime.stop()

    def get_scanner_status(self, scanner_id: str) -> ScannerRuntimeStatus | None:
        runtime = self._runtimes.get(scanner_id)
        if runtime is None:
            return None
        return runtime.get_status()

    def list_runtime_statuses(self) -> list[ScannerRuntimeStatus]:
        return [r.get_status() for r in self._runtimes.values()]

    async def shutdown(self) -> None:
        """Stop all scanners and release all resources on application shutdown."""
        async with self._lock:
            runtimes = list(self._runtimes.values())

        for runtime in runtimes:
            try:
                await runtime.stop()
            except Exception as exc:
                log_event(
                    "scanner_shutdown_error",
                    f"Error stopping scanner {runtime.scanner_id}: {exc}",
                    level=30,
                )
        self._runtimes.clear()
