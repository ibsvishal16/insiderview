"""Resting Liquidity Wall Detection Engine (ISTS-6.3 / OB-06).

Responsibilities:
- Ingests canonical Level-2 OrderBook snapshots and continuous depth updates.
- Identifies resting limit order walls exceeding absolute volume and relative distribution ratios.
- Evaluates strict temporal persistence duration and minimum observation counts before confirmation.
- Guards against zero-baseline division and insufficient depth context.
- Maintains explicit wall lifecycle: OBSERVED -> QUALIFYING -> CONFIRMED -> REDUCED -> REMOVED / STALE / INVALIDATED.
- Sequence gap or stale feed immediately invalidates continuity.
- Strictly rejects Exness Forex (quote-only provider).
- Never infers trade execution or market manipulation from orderbook level removal.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
import math
import time
from typing import Any, Callable, Literal

from app.db import DatabaseManager, LargeOrderEventInput
from app.diagnostics import log_event
from app.scanner.models import ScannerConfig, ScannerProvider


WallSide = Literal["BID", "ASK"]
WallLifecycleState = Literal[
    "OBSERVED",
    "QUALIFYING",
    "CONFIRMED",
    "REDUCED",
    "REMOVED",
    "STALE",
    "INVALIDATED",
]
WallAction = Literal[
    "APPEARED",
    "INCREASED",
    "REDUCED",
    "CONFIRMED",
    "REMOVED",
    "STALE",
    "INVALIDATED",
]


@dataclass
class LiquidityWallTrack:
    wall_id: str
    scanner_id: str
    provider: str
    product_type: str
    symbol: str
    side: WallSide
    price: float
    initial_quantity: float
    current_quantity: float
    peak_quantity: float
    first_observed_mono: float
    last_observed_mono: float
    observation_count: int
    first_timestamp_ms: int
    last_timestamp_ms: int
    last_sequence_vs: int
    generation: int
    state: WallLifecycleState = "OBSERVED"
    relative_ratio: float = 1.0
    baseline_quantity: float = 0.0
    is_confirmed: bool = False


@dataclass
class LiquidityWallEvent:
    event_id: str
    scanner_id: str
    provider: str
    product_type: str
    symbol: str
    instrument_key: str
    side: WallSide
    action: WallAction
    state: WallLifecycleState
    price: float
    quantity: float
    previous_quantity: float | None
    peak_quantity: float
    relative_ratio: float
    baseline_quantity: float
    persistence_sec: float
    observation_count: int
    timestamp_ms: int
    sequence_vs: int
    generation: int
    detection_timestamp_ms: int
    provenance: str

    def to_db_record(self) -> LargeOrderEventInput:
        return LargeOrderEventInput(
            event_id=self.event_id,
            instrument_id=self.instrument_key,
            symbol=self.symbol,
            provider=self.provider,
            product_type=self.product_type,
            event_kind="PENDING",
            side="BUY" if self.side == "BID" else "SELL",
            pending_action=self.action if self.action in (
                "APPEARED", "INCREASED", "REDUCED", "DISAPPEARED", "REPLENISHED"
            ) else "APPEARED",
            price=self.price,
            quantity=self.quantity,
            previous_quantity=self.previous_quantity,
            timestamp_ms=self.timestamp_ms,
            threshold_mode="RELATIVE_DEPTH_RATIO",
            threshold_value=self.baseline_quantity,
            baseline_value=self.baseline_quantity,
            relative_ratio=self.relative_ratio,
            event_source=f"{self.provider}_orderbook_wall",
            provenance=self.provenance,
        )

    def to_alert_event(self) -> Any:
        from app.scanner.alert_models import (
            AlertCategory,
            AlertEvent,
            AlertSeverity,
            AlertSourceType,
            ChartNavigationContext,
        )

        title = f"Resting {self.side} Wall {self.action} on {self.symbol} ({self.quantity:.2f} @ ${self.price:,.2f})"
        message = (
            f"Resting limit wall {self.action} at {self.price:,.2f}: {self.quantity:.2f} {self.symbol} "
            f"({self.relative_ratio:.1f}x baseline; persisted {self.persistence_sec:.1f}s across {self.observation_count} depth updates)"
        )
        severity = AlertSeverity.INFO
        if self.action in ("APPEARED", "INCREASED") and self.relative_ratio >= 10.0:
            severity = AlertSeverity.WARNING
        elif self.action in ("STALE", "INVALIDATED"):
            severity = AlertSeverity.WARNING

        valid_actions = {"APPEARED", "INCREASED", "REDUCED", "REMOVED", "STALE", "INVALIDATED"}
        safe_action = self.action if self.action in valid_actions else "APPEARED"

        return AlertEvent(
            id=f"alert-{self.event_id}",
            source_event_id=self.event_id,
            source_type=AlertSourceType.LIQUIDITY_WALL,
            scanner_id=self.scanner_id,
            instrument_id=self.instrument_key,
            provider=self.provider,
            product_type=self.product_type,
            symbol=self.symbol,
            timestamp_ms=self.timestamp_ms,
            ingested_at_ms=self.detection_timestamp_ms,
            category=AlertCategory.ORDERBOOK,
            severity=severity,
            title=title,
            message=message,
            trigger_price=self.price,
            threshold_value=self.baseline_quantity,
            wall_side=self.side,
            wall_price=self.price,
            wall_action=safe_action,
            depth_ratio=self.relative_ratio,
            provenance=self.provenance,
            chart_context=ChartNavigationContext(
                symbol=self.symbol,
                instrument_id=self.instrument_key,
                timestamp_ms=self.timestamp_ms,
                target_price=self.price,
            ),
        )


class RestingLiquidityWallEngine:
    """Engine tracking resting order book walls, persistence, and lifecycle transitions."""

    def __init__(
        self,
        scanner_id: str,
        config: ScannerConfig,
        db_manager: DatabaseManager | None = None,
        *,
        clock_fn: Callable[[], float] | None = None,
        default_ratio_threshold: float = 5.0,
        default_min_volume: float = 10.0,
        default_proximity_percent: float = 1.5,
        default_min_persistence_sec: float = 3.0,
        default_min_observations: int = 3,
        max_staleness_ms: float = 15000.0,
        max_events_history: int = 1000,
    ) -> None:
        self.scanner_id = scanner_id
        self.config = config
        self.db_manager = db_manager
        self._clock_fn = clock_fn or time.monotonic

        if self.config.provider.value == "EXNESS":
            raise ValueError(
                "Exness Official API Forex is strictly QUOTE-ONLY (volumeAvailable=False, volume=None). "
                "RestingLiquidityWallEngine cannot be initialized for Exness."
            )

        self.ratio_threshold = default_ratio_threshold
        self.min_volume = default_min_volume
        self.proximity_percent = default_proximity_percent
        self.min_persistence_sec = default_min_persistence_sec
        self.min_observations = default_min_observations
        self.max_staleness_ms = max_staleness_ms

        # Extract parameters from scanner conditions if configured
        for rule in self.config.conditions:
            if rule.type.value == "LIQUIDITY_WALL":
                p = rule.parameters
                if "minimum_volume" in p:
                    self.min_volume = float(p["minimum_volume"])
                if "depth_distribution_ratio" in p:
                    self.ratio_threshold = float(p["depth_distribution_ratio"])
                if "price_proximity_percent" in p:
                    self.proximity_percent = float(p["price_proximity_percent"])
                if "minimum_persistence_sec" in p:
                    self.min_persistence_sec = float(p["minimum_persistence_sec"])
                if "minimum_observations" in p:
                    self.min_observations = int(p["minimum_observations"])

        # Active tracked walls: (symbol, side, price) -> LiquidityWallTrack
        self._tracked_walls: dict[tuple[str, WallSide, float], LiquidityWallTrack] = {}
        # Last known sequence number per instrument to detect gaps
        self._last_sequence: dict[str, int] = {}
        # Current active generation per instrument
        self._current_generation: dict[str, int] = {}
        # Emitted events history
        self._emitted_events: deque[LiquidityWallEvent] = deque(maxlen=max_events_history)

    def advance_generation(self, symbol: str, new_generation: int) -> None:
        """Advance connection generation on reconnect/reset, invalidating prior wall continuity."""
        sym = symbol.upper().strip()
        self._current_generation[sym] = new_generation
        self._last_sequence.pop(sym, None)

        # Invalidate existing walls for this symbol
        now_mono = self._clock_fn()
        now_ms = int(time.time() * 1000)
        to_invalidate = [k for k in self._tracked_walls if k[0] == sym]
        for k in to_invalidate:
            track = self._tracked_walls[k]
            track.state = "INVALIDATED"
            track.is_confirmed = False
            self._emit_event(
                track=track,
                action="INVALIDATED",
                previous_qty=track.current_quantity,
                now_mono=now_mono,
                now_ms=now_ms,
                reason="Connection generation advanced; continuity invalidated",
            )
            del self._tracked_walls[k]

    def _calculate_baseline(
        self,
        target_price: float,
        levels: list[tuple[float, float]],
    ) -> float | None:
        """Compute local depth baseline excluding the target level.
        
        Returns None if population is < 3 levels (INSUFFICIENT_DEPTH_CONTEXT).
        """
        other_qtys = [q for p, q in levels if abs(p - target_price) > 1e-9 and q > 0]
        if len(other_qtys) < 3:
            return None
        # Sort and take median to avoid outlier skew
        other_qtys.sort()
        mid = len(other_qtys) // 2
        median_qty = other_qtys[mid] if len(other_qtys) % 2 != 0 else (other_qtys[mid - 1] + other_qtys[mid]) / 2.0
        return median_qty if median_qty > 0 else None

    def _emit_event(
        self,
        track: LiquidityWallTrack,
        action: WallAction,
        previous_qty: float | None,
        now_mono: float,
        now_ms: int,
        reason: str = "",
    ) -> LiquidityWallEvent:
        dur = max(0.0, now_mono - track.first_observed_mono)
        inst_key = f"{track.provider}:{track.product_type}:{track.symbol}"
        ev_id = f"wall:{self.scanner_id}:{inst_key}:{track.side}:{track.price}:{action}:{track.last_sequence_vs}"

        event = LiquidityWallEvent(
            event_id=ev_id,
            scanner_id=self.scanner_id,
            provider=track.provider,
            product_type=track.product_type,
            symbol=track.symbol,
            instrument_key=inst_key,
            side=track.side,
            action=action,
            state=track.state,
            price=track.price,
            quantity=track.current_quantity,
            previous_quantity=previous_qty,
            peak_quantity=track.peak_quantity,
            relative_ratio=track.relative_ratio,
            baseline_quantity=track.baseline_quantity,
            persistence_sec=round(dur, 3),
            observation_count=track.observation_count,
            timestamp_ms=track.last_timestamp_ms,
            sequence_vs=track.last_sequence_vs,
            generation=track.generation,
            detection_timestamp_ms=now_ms,
            provenance=f"L2_{track.provider}_{track.product_type}",
        )
        self._emitted_events.append(event)
        return event

    def process_orderbook_snapshot(
        self,
        symbol: str,
        bids: list[tuple[float, float]],
        asks: list[tuple[float, float]],
        sequence_vs: int,
        timestamp_ms: int,
        generation: int = 1,
    ) -> list[LiquidityWallEvent]:
        """Ingest a validated snapshot, evaluating liquidity walls and continuity."""
        sym = symbol.upper().strip()
        provider = self.config.provider.value
        product_type = self.config.product_type.value

        if provider != "COINDCX" and provider != "BINANCE":
            return []
        if sym not in self.config.instruments:
            return []

        # Enforce provider depth limits
        if provider == "COINDCX":
            max_depth = 200 if product_type == "SPOT" else 50
            bids = bids[:max_depth]
            asks = asks[:max_depth]
        elif provider == "BINANCE":
            bids = bids[:500]
            asks = asks[:500]

        now_mono = self._clock_fn()
        now_ms = int(time.time() * 1000)

        # 1. Generation check: reject older generations
        current_gen = self._current_generation.get(sym, generation)
        if generation < current_gen:
            log_event(
                "scanner_wall_stale_generation",
                f"Orderbook update generation {generation} < current {current_gen} for {sym}",
                level=20,
            )
            return []
        self._current_generation[sym] = generation

        # 2. Sequence gap check: if non-contiguous sequence, invalidate existing continuity
        last_seq = self._last_sequence.get(sym)
        if last_seq is not None and sequence_vs > last_seq + 1:
            log_event(
                "scanner_wall_sequence_gap",
                f"Sequence gap detected for {sym}: last={last_seq}, new={sequence_vs}. Invalidating wall continuity.",
                level=30,
            )
            # Invalidate all walls on this symbol
            to_remove = [k for k in self._tracked_walls if k[0] == sym]
            for k in to_remove:
                t = self._tracked_walls[k]
                t.state = "INVALIDATED"
                t.is_confirmed = False
                self._emit_event(
                    t, "INVALIDATED", t.current_quantity, now_mono, now_ms,
                    reason=f"Sequence gap: expected {last_seq+1}, got {sequence_vs}",
                )
                del self._tracked_walls[k]

        self._last_sequence[sym] = sequence_vs

        # 3. Check staleness
        if abs(now_ms - timestamp_ms) > self.max_staleness_ms:
            log_event(
                "scanner_wall_feed_stale",
                f"Feed timestamp {timestamp_ms} is stale (> {self.max_staleness_ms}ms)",
                level=30,
            )
            # Invalidate walls due to staleness
            to_stale = [k for k in self._tracked_walls if k[0] == sym]
            for k in to_stale:
                t = self._tracked_walls[k]
                t.state = "STALE"
                t.is_confirmed = False
                self._emit_event(t, "STALE", t.current_quantity, now_mono, now_ms, reason="Feed stale")
                del self._tracked_walls[k]
            return []

        # 4. Compute mid-price
        best_bid = bids[0][0] if bids else None
        best_ask = asks[0][0] if asks else None
        mid_price = None
        if best_bid is not None and best_ask is not None:
            mid_price = (best_bid + best_ask) / 2.0

        emitted: list[LiquidityWallEvent] = []
        observed_keys_in_update: set[tuple[str, WallSide, float]] = set()

        # Helper to process side
        def evaluate_side(side: WallSide, levels: list[tuple[float, float]]):
            nonlocal emitted
            for price, qty in levels:
                if qty <= 0:
                    continue

                # Absolute threshold check
                if qty < self.min_volume:
                    continue

                # Proximity check
                if mid_price is not None and mid_price > 0:
                    dist_pct = abs(price - mid_price) / mid_price * 100.0
                    if dist_pct > self.proximity_percent:
                        continue

                # Relative depth ratio baseline check
                baseline = self._calculate_baseline(price, levels)
                if baseline is None or baseline <= 0:
                    # Insufficient depth context or zero baseline: cannot claim wall
                    continue

                ratio = qty / baseline
                if ratio < self.ratio_threshold:
                    continue

                key = (sym, side, price)
                observed_keys_in_update.add(key)

                track = self._tracked_walls.get(key)
                if track is None:
                    # New observed wall
                    track = LiquidityWallTrack(
                        wall_id=f"wall_{sym}_{side}_{price}",
                        scanner_id=self.scanner_id,
                        provider=provider,
                        product_type=product_type,
                        symbol=sym,
                        side=side,
                        price=price,
                        initial_quantity=qty,
                        current_quantity=qty,
                        peak_quantity=qty,
                        first_observed_mono=now_mono,
                        last_observed_mono=now_mono,
                        observation_count=1,
                        first_timestamp_ms=timestamp_ms,
                        last_timestamp_ms=timestamp_ms,
                        last_sequence_vs=sequence_vs,
                        generation=generation,
                        state="OBSERVED",
                        relative_ratio=round(ratio, 2),
                        baseline_quantity=round(baseline, 4),
                        is_confirmed=False,
                    )
                    self._tracked_walls[key] = track
                    ev = self._emit_event(track, "APPEARED", None, now_mono, now_ms)
                    emitted.append(ev)
                else:
                    # Update existing track
                    prev_qty = track.current_quantity
                    track.current_quantity = qty
                    track.peak_quantity = max(track.peak_quantity, qty)
                    track.observation_count += 1
                    track.last_observed_mono = now_mono
                    track.last_timestamp_ms = timestamp_ms
                    track.last_sequence_vs = sequence_vs
                    track.relative_ratio = round(ratio, 2)
                    track.baseline_quantity = round(baseline, 4)

                    action: WallAction | None = None
                    if qty > prev_qty:
                        action = "INCREASED"
                    elif qty < prev_qty:
                        action = "REDUCED"
                        track.state = "REDUCED"

                    dur = now_mono - track.first_observed_mono
                    if not track.is_confirmed:
                        if dur >= self.min_persistence_sec and track.observation_count >= self.min_observations:
                            track.is_confirmed = True
                            track.state = "CONFIRMED"
                            action = "CONFIRMED"
                        else:
                            track.state = "QUALIFYING"

                    if action:
                        ev = self._emit_event(track, action, prev_qty, now_mono, now_ms)
                        emitted.append(ev)

        evaluate_side("BID", bids)
        evaluate_side("ASK", asks)

        # 5. Handle explicit level removals (if a previously tracked wall on this side is missing or 0 in snapshot)
        tracked_keys_for_sym = [k for k in self._tracked_walls if k[0] == sym]
        for key in tracked_keys_for_sym:
            if key not in observed_keys_in_update:
                _, side, price = key
                # Check if price was explicitly set to 0 or absent from current side levels
                current_levels = bids if side == "BID" else asks
                # If price is within range of levels and not present, it was removed
                min_p = current_levels[-1][0] if current_levels else 0.0
                max_p = current_levels[0][0] if current_levels else 0.0
                if side == "BID":
                    in_range = (min_p <= price <= max_p)
                else:
                    in_range = (max_p <= price <= min_p) if max_p > min_p else (min_p <= price <= max_p)

                if in_range:
                    track = self._tracked_walls[key]
                    prev_qty = track.current_quantity
                    track.current_quantity = 0.0
                    track.state = "REMOVED"
                    track.is_confirmed = False
                    ev = self._emit_event(
                        track, "REMOVED", prev_qty, now_mono, now_ms,
                        reason="Orderbook level removed (no trade execution inferred)",
                    )
                    emitted.append(ev)
                    del self._tracked_walls[key]

        return emitted

    def get_tracked_walls(self) -> list[LiquidityWallTrack]:
        return list(self._tracked_walls.values())

    def get_emitted_events(self) -> list[LiquidityWallEvent]:
        return list(self._emitted_events)

    def clear(self) -> None:
        self._tracked_walls.clear()
        self._last_sequence.clear()
        self._current_generation.clear()
        self._emitted_events.clear()
