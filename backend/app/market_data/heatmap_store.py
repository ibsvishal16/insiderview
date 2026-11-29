"""Historical Order Book Liquidity Heatmap Snapshot Collector & Query Layer (Phase 8.1).

Responsibilities:
- Sample synchronized `InstrumentOrderBook` depth at bounded intervals (default 2000ms)
  with strict per-instrument Spot (`COINDCX:SPOT:*`, `BINANCE:SPOT:*`) vs Futures
  (`COINDCX:FUTURES:*`, `BINANCE:FUTURES:*`) isolation.
- Never fabricate historical liquidity prior to capture start or across disconnects.
- Record explicit `RECONNECT_GAP` / `STALE_GAP` markers when sequence gaps or
  WebSocket disconnects interrupt L2 depth continuity.
- Batch-flush snapshots asynchronously to SQLite WAL (`orderbook_heatmap_snapshots`)
  and merge un-flushed in-memory slices seamlessly into query responses.
"""

from __future__ import annotations

from collections import OrderedDict
import math
import time
from typing import Any

from app.db import (
    HEATMAP_MAX_SNAPSHOTS_PER_INSTRUMENT,
    HEATMAP_RETENTION_HOURS,
    DatabaseManager,
    HeatmapSnapshotInput,
)
from app.market_data.orderbook_engine import InstrumentOrderBook, _snap_price_bucket
from app.market_data.trade_processor import ProductTypeLiteral
from decimal import ROUND_CEILING, ROUND_FLOOR

DEFAULT_HEATMAP_CAPTURE_INTERVAL_MS = 2_000
DEFAULT_HEATMAP_MAX_LEVELS_PER_SIDE = 500
MAX_PENDING_HEATMAP_SNAPSHOTS = 1_500


def aggregate_levels_by_step(
    levels: list[list[float]],
    step: float,
    side: str,
) -> list[list[float]]:
    """Aggregate `[price, qty]` pairs cleanly to `step` (`ROUND_FLOOR` bids, `ROUND_CEILING` asks)."""
    if not levels or not math.isfinite(step) or step <= 0.0:
        return levels
    mode = ROUND_FLOOR if side == "bid" else ROUND_CEILING
    buckets: dict[float, float] = {}
    for row in levels:
        if len(row) < 2:
            continue
        p, q = float(row[0]), float(row[1])
        if p <= 0 or q <= 0:
            continue
        bp = _snap_price_bucket(p, step, mode)
        buckets[bp] = round(buckets.get(bp, 0.0) + q, 10)
    ordered = sorted(buckets.items(), key=lambda item: -item[0] if side == "bid" else item[0])
    return [[p, q] for p, q in ordered]


class HeatmapSnapshotCollector:
    """Bounded in-memory sampler & SQLite write-behind coordinator for historical L2 liquidity."""

    def __init__(
        self,
        *,
        capture_interval_ms: int = DEFAULT_HEATMAP_CAPTURE_INTERVAL_MS,
        max_levels_per_side: int = DEFAULT_HEATMAP_MAX_LEVELS_PER_SIDE,
        retention_hours: int = HEATMAP_RETENTION_HOURS,
    ) -> None:
        self.capture_interval_ms = max(250, int(capture_interval_ms))
        self.max_levels_per_side = max(10, min(1000, int(max_levels_per_side)))
        self.retention_hours = max(1, int(retention_hours))

        self._last_capture_ms: dict[str, int] = {}
        self._gap_start_ms: dict[str, int] = {}
        self._pending: OrderedDict[tuple[str, int], HeatmapSnapshotInput] = OrderedDict()
        self._latest_memory: dict[str, dict[str, Any]] = {}
        self.captured_count: int = 0
        self.flushed_count: int = 0

    def record_gap_start(
        self,
        instrument_id: str,
        *,
        reason: str = "WS_DISCONNECT",
        ts_ms: int | None = None,
    ) -> None:
        key = instrument_id.strip().upper()
        now_ms = int(ts_ms) if ts_ms is not None else int(time.time() * 1000)
        if key not in self._gap_start_ms:
            self._gap_start_ms[key] = now_ms

    def mark_product_gap_start(
        self,
        books: list[InstrumentOrderBook],
        product_type: ProductTypeLiteral,
        *,
        provider: str | None = None,
        ts_ms: int | None = None,
    ) -> None:
        now_ms = int(ts_ms) if ts_ms is not None else int(time.time() * 1000)
        target_provider = provider.strip().upper() if provider else None
        for bk in books:
            if target_provider and bk.provider != target_provider:
                continue
            if bk.product_type == product_type:
                self.record_gap_start(bk.instrument_id, ts_ms=now_ms)

    def pending_count(self) -> int:
        return len(self._pending)

    def _enqueue(self, item: HeatmapSnapshotInput) -> None:
        k = (item.instrument_id, item.timestamp_ms)
        self._pending[k] = item
        self._pending.move_to_end(k)
        while len(self._pending) > MAX_PENDING_HEATMAP_SNAPSHOTS:
            self._pending.popitem(last=False)

    def capture_from_book(
        self,
        book: InstrumentOrderBook,
        *,
        now_ms: int | None = None,
        force: bool = False,
    ) -> dict[str, Any] | None:
        """Sample a downsampled snapshot from `book` if synchronized & interval elapsed."""
        key = book.instrument_id.strip().upper()
        ts_now = int(now_ms) if now_ms is not None else int(time.time() * 1000)

        if book.sync_status != "SYNCHRONIZED":
            if book.sync_status in ("STALE", "RESYNCING"):
                self.record_gap_start(key, ts_ms=ts_now)
            return None

        # Emit explicit non-interpolated gap boundary if book just recovered from stale/disconnect
        gap_started = self._gap_start_ms.pop(key, None)
        if gap_started is not None and ts_now > gap_started:
            gap_ts = max(1, min(gap_started, ts_now - 1))
            gap_row = HeatmapSnapshotInput(
                instrument_id=key,
                symbol=book.symbol,
                provider=book.provider,
                product_type=book.product_type,
                timestamp_ms=gap_ts,
                tick_size=book.tick_size,
                best_bid=None,
                best_ask=None,
                midpoint=None,
                sequence_vs=book.last_vs,
                bids=[],
                asks=[],
                provenance=f"{book.provider}_{book.product_type}_RECONNECT_GAP",
                completeness_status="RECONNECT_GAP",
                has_missing_data=True,
                gap_start_ms=gap_started,
                gap_end_ms=ts_now,
            )
            self._enqueue(gap_row)

        last_ts = self._last_capture_ms.get(key)
        if not force and last_ts is not None and (ts_now - last_ts) < self.capture_interval_ms:
            return None

        # Snap timestamp to capture_interval_ms grid when unforced so snapshots stay tidy & evenly spaced
        bucket_ts = ts_now if force else (ts_now // self.capture_interval_ms) * self.capture_interval_ms
        if bucket_ts <= 0:
            bucket_ts = ts_now

        sorted_bids = sorted(((p, q) for p, q in book.bids.items() if q > 0), key=lambda x: -x[0])
        sorted_asks = sorted(((p, q) for p, q in book.asks.items() if q > 0), key=lambda x: x[0])
        if not sorted_bids and not sorted_asks:
            return None

        was_capped = (
            len(sorted_bids) > self.max_levels_per_side
            or len(sorted_asks) > self.max_levels_per_side
        )
        bids_slice = [[p, q] for p, q in sorted_bids[: self.max_levels_per_side]]
        asks_slice = [[p, q] for p, q in sorted_asks[: self.max_levels_per_side]]
        best_bid = sorted_bids[0][0] if sorted_bids else None
        best_ask = sorted_asks[0][0] if sorted_asks else None
        midpoint = (
            ((best_bid + best_ask) / 2.0)
            if (best_bid is not None and best_ask is not None)
            else (best_bid or best_ask)
        )

        snap_input = HeatmapSnapshotInput(
            instrument_id=key,
            symbol=book.symbol,
            provider=book.provider,
            product_type=book.product_type,
            timestamp_ms=bucket_ts,
            tick_size=book.tick_size,
            best_bid=best_bid,
            best_ask=best_ask,
            midpoint=midpoint,
            sequence_vs=book.last_vs,
            bids=bids_slice,
            asks=asks_slice,
            provenance=f"{book.provider}_{book.product_type}_L2_SNAPSHOT",
            completeness_status="PARTIAL_DEPTH_CAPPED" if was_capped else "COMPLETE",
            has_missing_data=False,
        )
        self._enqueue(snap_input)
        self._last_capture_ms[key] = bucket_ts
        self.captured_count += 1

        col_dict = {
            "instrumentId": key,
            "symbol": book.symbol,
            "provider": book.provider,
            "productType": book.product_type,
            "timestampMs": bucket_ts,
            "tickSize": book.tick_size,
            "bestBid": best_bid,
            "bestAsk": best_ask,
            "midpoint": midpoint,
            "sequenceVs": book.last_vs,
            "bids": bids_slice,
            "asks": asks_slice,
            "provenance": snap_input.provenance,
            "completenessStatus": snap_input.completeness_status,
            "hasMissingData": False,
            "gapStartMs": None,
            "gapEndMs": None,
        }
        self._latest_memory[key] = col_dict
        return col_dict

    async def flush_to_db(self, db: DatabaseManager | None) -> int:
        if db is None or not self._pending:
            return 0
        batch = list(self._pending.values())
        self._pending.clear()
        try:
            written = await db.insert_heatmap_snapshots(batch)
            self.flushed_count += written
            return written
        except Exception:
            # Re-queue cleanly on transient DB contention
            for item in batch:
                self._enqueue(item)
            return 0

    def remove_instrument(self, instrument_id: str) -> None:
        key = instrument_id.strip().upper()
        self._last_capture_ms.pop(key, None)
        self._gap_start_ms.pop(key, None)
        self._latest_memory.pop(key, None)

    async def query_heatmap_view(
        self,
        *,
        db: DatabaseManager,
        instrument_id: str,
        symbol: str,
        provider: str,
        product_type: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        price_step: float = 0.0,
        limit: int = 600,
    ) -> dict[str, Any]:
        key = instrument_id.strip().upper()
        db_res = await db.query_heatmap_snapshots(
            instrument_id=key,
            start_time_ms=start_time_ms,
            end_time_ms=end_time_ms,
            limit=limit,
        )

        # Merge un-flushed pending snapshots seamlessly
        merged: dict[int, dict[str, Any]] = {
            int(col["timestampMs"]): col for col in db_res["snapshots"]
        }
        for (p_inst, p_ts), item in self._pending.items():
            if p_inst != key:
                continue
            if start_time_ms is not None and p_ts < start_time_ms:
                continue
            if end_time_ms is not None and p_ts > end_time_ms:
                continue
            merged[p_ts] = {
                "instrumentId": item.instrument_id,
                "symbol": item.symbol,
                "provider": item.provider,
                "productType": item.product_type,
                "timestampMs": item.timestamp_ms,
                "tickSize": item.tick_size,
                "bestBid": item.best_bid,
                "bestAsk": item.best_ask,
                "midpoint": item.midpoint,
                "sequenceVs": item.sequence_vs,
                "bids": item.bids,
                "asks": item.asks,
                "provenance": item.provenance,
                "completenessStatus": item.completeness_status,
                "hasMissingData": item.has_missing_data,
                "gapStartMs": item.gap_start_ms,
                "gapEndMs": item.gap_end_ms,
            }

        ordered_ts = sorted(merged.keys())
        if len(ordered_ts) > limit:
            ordered_ts = ordered_ts[-limit:]

        columns: list[dict[str, Any]] = []
        gaps: list[dict[str, int | str]] = []
        max_qty = 0.0
        for ts in ordered_ts:
            col = dict(merged[ts])
            if col.get("hasMissingData"):
                if col.get("gapStartMs") and col.get("gapEndMs"):
                    gaps.append(
                        {
                            "startMs": int(col["gapStartMs"]),
                            "endMs": int(col["gapEndMs"]),
                            "reason": str(col.get("completenessStatus") or "RECONNECT_GAP"),
                        }
                    )
                columns.append(col)
                continue

            bids = col.get("bids") or []
            asks = col.get("asks") or []
            if price_step > 0.0:
                bids = aggregate_levels_by_step(bids, price_step, "bid")
                asks = aggregate_levels_by_step(asks, price_step, "ask")
                col["bids"] = bids
                col["asks"] = asks

            for _, q in bids:
                if q > max_qty:
                    max_qty = float(q)
            for _, q in asks:
                if q > max_qty:
                    max_qty = float(q)
            columns.append(col)

        cap_range = dict(db_res["captureRange"])
        if ordered_ts:
            earliest_mem = ordered_ts[0]
            latest_mem = ordered_ts[-1]
            if cap_range["earliestMs"] is None or earliest_mem < cap_range["earliestMs"]:
                cap_range["earliestMs"] = earliest_mem
            if cap_range["latestMs"] is None or latest_mem > cap_range["latestMs"]:
                cap_range["latestMs"] = latest_mem
            cap_range["snapshotCount"] = max(cap_range["snapshotCount"], len(columns))

        cap_range["captureIntervalMs"] = self.capture_interval_ms
        cap_range["retentionHours"] = self.retention_hours
        cap_range["maxSnapshotsPerInstrument"] = HEATMAP_MAX_SNAPSHOTS_PER_INSTRUMENT

        return {
            "instrumentId": key,
            "symbol": symbol,
            "provider": provider,
            "productType": product_type,
            "available": True,
            "reason": None if columns else f"Collecting live {provider} L2 heatmap history...",
            "priceStep": price_step,
            "maxObservedQty": round(max_qty, 8),
            "captureRange": cap_range,
            "gaps": gaps,
            "columns": columns,
            "methodologyNote": (
                f"Heatmap renders genuinely captured {provider} Level-2 snapshots. Time ranges prior to capture start "
                "or during reconnect/stale gaps remain visibly unavailable and are never interpolated."
            ),
        }
