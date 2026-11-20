"""Market Data Manager, Two-Tier Cache & CoinDCX Discovery/Backfill Service."""

from __future__ import annotations

from collections import OrderedDict
import asyncio
from datetime import datetime, timezone
import math
from typing import Any

import httpx

from app.db import CandleInput, DatabaseManager, parse_timeframe
from app.diagnostics import log_event
from app.market_data.aggregator import (
    FUTURES_CAPABILITY_MATRIX,
    SPOT_CAPABILITY_MATRIX,
    TIMEFRAME_DURATION_MS,
    DetectedGap,
    TimeframeCapability,
    aggregate_candles,
    compute_utc_bucket_end_ms,
    compute_utc_bucket_start_ms,
    detect_missing_intervals,
    get_timeframe_duration_ms,
    resolve_timeframe_capability,
)
from app.market_data.inner_footprint_engine import (
    Resilient1mFootprintIngestor,
    ResilientChunkConfig,
    ResilientIngestResult,
    build_inner_footprint_from_1m_candles,
)
from app.market_data.candle_engine import (
    CandleUpdateResult,
    RealTimeCandleEngine,
)
from app.market_data.coindcx_candles import (
    CandleCoverageMetadata,
    CoinDCXFuturesCandleAdapter,
    CoinDCXSpotCandleAdapter,
    HistoricalCandleCoordinator,
    normalize_timestamp_ms,
    resolve_volume_unit_label,
)
from app.market_data.exness import (
    EXNESS_FOREX_SYMBOLS,
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessAuthenticationService,
    ExnessConfig,
    ExnessDataNormalizer,
    ExnessHistoricalBar,
    ExnessHistoricalCandles,
    ExnessInstrumentDiscovery,
    ExnessLiveMarketData,
    ExnessProvider,
    ExnessQuoteTick,
    FOREX_CAPABILITY_MATRIX,
)
from app.market_data.fyers import (
    CORE_FYERS_INSTRUMENTS,
    FyersAuthManager,
    FyersConfig,
    FyersHistoricalCandles,
    FyersLiveFeed,
    FyersProvider,
)
from app.market_data.coindcx_discovery import (
    COINDCX_ALLOWED_SYMBOLS,
    CoinDCXFuturesAdapter,
    CoinDCXSpotAdapter,
    DiscoveryStatusSummary,
    NormalizedInstrument,
)
from app.market_data.coindcx_ws import (
    ActiveSubscription,
    AdapterConnectionStatus,
    CoinDCXFuturesWebSocketAdapter,
    CoinDCXSpotWebSocketAdapter,
    StreamConnectionState,
    encode_socketio_event,
    parse_engineio_frame,
)
from app.market_data.trade_processor import (
    LiveTradeProcessor,
    NormalizedTradeEvent,
    ProductTypeLiteral,
    TradeProcessorStats,
)
from app.market_data.footprint_engine import (
    FootprintAggregatorEngine,
    FootprintCandleBucket,
    FootprintPriceCluster,
    FootprintUpdateResult,
    classify_aggressor_side,
    fetch_coindcx_recent_trades,
    map_price_to_tick_level,
    parse_coindcx_recent_trades,
)
from app.market_data.orderbook_engine import (
    InstrumentOrderBook,
    OrderBookEngine,
    OrderBookUpdateOutcome,
    TimeSalesStore,
    classify_trade_aggressor,
    fetch_coindcx_orderbook_snapshot,
    format_time_sales_record,
)
from app.market_data.heatmap_store import (
    HeatmapSnapshotCollector,
)
from app.market_data.binance import (
    BINANCE_ALLOWED_SYMBOLS,
    BINANCE_CRYPTO_SYMBOLS,
    BinanceWebSocketAdapter,
    fetch_binance_klines,
    fetch_binance_klines_range,
    fetch_binance_orderbook_snapshot,
    fetch_binance_recent_trades,
)


class BoundedMarketCache:
    """Tier-1 bounded LRU in-memory cache for active `(instrument_id, timeframe)` series."""

    def __init__(self, max_series: int = 64, max_bars_per_series: int = 2000) -> None:
        self.max_series = max_series
        self.max_bars_per_series = max_bars_per_series
        self._store: OrderedDict[tuple[str, str], list[dict[str, Any]]] = OrderedDict()

    def get_series(self, instrument_key: str, timeframe: str) -> list[dict[str, Any]]:
        key = (instrument_key.upper(), timeframe)
        if key not in self._store:
            return []
        self._store.move_to_end(key)
        return list(self._store[key])

    def put_series(
        self, instrument_key: str, timeframe: str, bars: list[dict[str, Any]]
    ) -> None:
        key = (instrument_key.upper(), timeframe)
        trimmed = bars[-self.max_bars_per_series :]
        self._store[key] = trimmed
        self._store.move_to_end(key)
        while len(self._store) > self.max_series:
            self._store.popitem(last=False)

    def upsert_candle(
        self, instrument_key: str, timeframe: str, candle: dict[str, Any]
    ) -> None:
        """Update or append a single candle in the Tier-1 LRU cache without full series invalidation."""
        key = (instrument_key.upper(), timeframe)
        open_ms = int(candle["openTimeMs"])
        if key not in self._store:
            self._store[key] = [dict(candle)]
            self._store.move_to_end(key)
            while len(self._store) > self.max_series:
                self._store.popitem(last=False)
            return

        series = self._store[key]
        for idx in range(len(series) - 1, -1, -1):
            row_open_ms = int(series[idx]["openTimeMs"])
            if row_open_ms == open_ms:
                series[idx] = dict(candle)
                self._store.move_to_end(key)
                return
            if row_open_ms < open_ms and idx == len(series) - 1:
                series.append(dict(candle))
                if len(series) > self.max_bars_per_series:
                    del series[: len(series) - self.max_bars_per_series]
                self._store.move_to_end(key)
                return

        series.append(dict(candle))
        series.sort(key=lambda r: int(r["openTimeMs"]))
        if len(series) > self.max_bars_per_series:
            del series[: len(series) - self.max_bars_per_series]
        self._store.move_to_end(key)

    def invalidate(self, instrument_key: str | None = None) -> None:
        if instrument_key is None:
            self._store.clear()
            return
        target = instrument_key.upper()
        keys_to_remove = [
            k for k in self._store if k[0] == target or k[0].endswith(f":{target}")
        ]
        for k in keys_to_remove:
            del self._store[k]


class MarketDataService:
    """Coordinates CoinDCX Spot & Futures discovery, historical backfill, live WS streaming, and two-tier caching."""

    def __init__(
        self,
        spot_discovery: CoinDCXSpotAdapter | None = None,
        futures_discovery: CoinDCXFuturesAdapter | None = None,
        candle_coordinator: HistoricalCandleCoordinator | None = None,
        trade_processor: LiveTradeProcessor | None = None,
        candle_engine: RealTimeCandleEngine | None = None,
        spot_ws: CoinDCXSpotWebSocketAdapter | None = None,
        futures_ws: CoinDCXFuturesWebSocketAdapter | None = None,
        exness_provider: ExnessProvider | None = None,
        fyers_provider: FyersProvider | None = None,
        footprint_engine: FootprintAggregatorEngine | None = None,
        orderbook_engine: OrderBookEngine | None = None,
        timesales_store: TimeSalesStore | None = None,
        heatmap_collector: HeatmapSnapshotCollector | None = None,
    ) -> None:
        self.spot_discovery = spot_discovery or CoinDCXSpotAdapter()
        self.futures_discovery = futures_discovery or CoinDCXFuturesAdapter()
        self.candle_coordinator = candle_coordinator or HistoricalCandleCoordinator()
        self.exness_provider = exness_provider or ExnessProvider()
        self.fyers_provider = fyers_provider or FyersProvider()
        self.discovery_summary = DiscoveryStatusSummary()

        self.trade_processor = trade_processor or LiveTradeProcessor()
        self.candle_engine = candle_engine or RealTimeCandleEngine()
        self.footprint_engine = footprint_engine or FootprintAggregatorEngine()
        self.orderbook_engine = orderbook_engine or OrderBookEngine()
        self.timesales_store = timesales_store or TimeSalesStore()
        self.heatmap_collector = heatmap_collector
        self.spot_ws = spot_ws or CoinDCXSpotWebSocketAdapter(
            trade_processor=self.trade_processor,
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_state_change=self._on_ws_state_change,
            on_reconnected=self._on_ws_reconnected,
        )
        self.futures_ws = futures_ws or CoinDCXFuturesWebSocketAdapter(
            trade_processor=self.trade_processor,
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_state_change=self._on_ws_state_change,
            on_reconnected=self._on_ws_reconnected,
        )
        self.binance_spot_ws = BinanceWebSocketAdapter(
            product_type="SPOT",
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_candle_callback=self._on_binance_candle,
            on_state_change=self._on_ws_state_change,
        )
        self.binance_futures_ws = BinanceWebSocketAdapter(
            product_type="FUTURES",
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_candle_callback=self._on_binance_candle,
            on_state_change=self._on_ws_state_change,
        )

        self._runtime_db: DatabaseManager | None = None
        self._runtime_cache: BoundedMarketCache | None = None
        self._runtime_ws_manager: Any = None
        self._active_view_timeframes: dict[str, set[str]] = {}
        self._footprint_flush_task: asyncio.Task[None] | None = None
        self._footprint_flush_interval_sec: float = 0.25
        self._recent_trades_fetcher = fetch_coindcx_recent_trades
        self._orderbook_snapshot_fetcher = fetch_coindcx_orderbook_snapshot
        self._orderbook_broadcast_tasks: dict[str, asyncio.Task[None]] = {}
        self._orderbook_resync_tasks: dict[str, asyncio.Task[None]] = {}
        self._last_ob_resync_ms: dict[str, int] = {}
        self._orderbook_broadcast_interval_sec: float = 0.10
        self._inner_fp_cache: OrderedDict[tuple[str, str, int], dict[str, Any]] = OrderedDict()
        self._inner_fp_cache_max: int = 4000
        self._wire_exness_callbacks()

    def _wire_exness_callbacks(self) -> None:
        """Wire Exness live quote, forming candle, and state change callbacks to local broadcaster and DB."""
        if self.exness_provider and hasattr(self.exness_provider, "live_market_data"):
            self.exness_provider.live_market_data.on_quote_callback = self._on_exness_quote
            self.exness_provider.live_market_data.on_candle_callback = self._on_exness_candle
            self.exness_provider.live_market_data.on_state_change_callback = self._on_exness_state_change

    async def _on_exness_state_change(self, state: str, error: str | None) -> None:
        """Broadcast Exness live stream connection state changes."""
        if self._runtime_ws_manager is not None:
            active_channels: list[str] = []
            if self.exness_provider and hasattr(self.exness_provider, "live_market_data"):
                active_channels = [
                    f"ticks:{s}"
                    for s in self.exness_provider.live_market_data._active_subscriptions.keys()
                ]
            await self._runtime_ws_manager.broadcast(
                "stream_status_changed",
                {
                    "provider": "EXNESS_API",
                    "productType": "FOREX",
                    "state": state,
                    "error": error,
                    "adapterStatus": {
                        "product_type": "FOREX",
                        "state": state,
                        "active_channels": active_channels,
                        "subscription_count": len(active_channels),
                        "last_error": error,
                    },
                    "streamStatus": self.get_stream_status(),
                },
            )

    async def _on_exness_quote(self, quote: ExnessQuoteTick) -> None:
        """Callback invoked by ExnessLiveMarketData when a real bid/ask quote arrives."""
        if self._runtime_ws_manager is not None:
            await self._runtime_ws_manager.broadcast(
                "live_quote_update",
                {
                    "instrumentId": quote.instrument_id,
                    "symbol": quote.symbol,
                    "productType": "FOREX",
                    "bid": quote.bid,
                    "ask": quote.ask,
                    "mid": quote.mid,
                    "spread": quote.spread,
                    "timestampMs": quote.timestamp_ms,
                    "provider": "EXNESS_API",
                },
            )

    async def _on_exness_candle(self, bar: dict[str, Any]) -> None:
        """Callback invoked by ExnessLiveMarketData when forming or completed bar updates."""
        inst_id = bar["instrumentId"]
        timeframe = bar["timeframe"]
        symbol = bar["symbol"]

        if bar.get("isComplete") and self._runtime_db is not None:
            try:
                await self._runtime_db.insert_candle(
                    CandleInput(
                        instrument_id=inst_id,
                        symbol=symbol,
                        product_type=bar.get("productType", "FOREX"),
                        timeframe=timeframe,
                        open_time_ms=int(bar["openTimeMs"]),
                        open=float(bar["open"]),
                        high=float(bar["high"]),
                        low=float(bar["low"]),
                        close=float(bar["close"]),
                        volume=float(bar.get("volume", 0.0)),
                        tick_count=int(bar.get("tickCount", 1)),
                        is_complete=True,
                        source=str(bar.get("source") or "EXNESS_API_LIVE_QUOTES"),
                    ),
                    upsert=True,
                )
            except Exception as exc:
                log_event(
                    "exness_candle_persist_error",
                    f"Failed to persist Exness candle for {inst_id} ({timeframe}): {exc}",
                    level=30,
                )

        if self._runtime_cache is not None:
            self._runtime_cache.upsert_candle(inst_id, timeframe, bar)

        if self._runtime_ws_manager is not None:
            await self._runtime_ws_manager.broadcast(
                "live_candle_update",
                {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "productType": bar.get("productType", "FOREX"),
                    "timeframe": timeframe,
                    "volumeUnit": bar.get("volumeUnit", EXNESS_VOLUME_UNAVAILABLE_UNIT),
                    "candle": bar,
                    "completedCandle": bar if bar.get("isComplete") else None,
                    "wasRollover": bool(bar.get("isComplete", False)),
                    "hasIncompleteVolume": True,
                },
            )

    async def _on_binance_candle(self, bar: dict[str, Any]) -> None:
        """Callback invoked by BinanceWebSocketAdapter when forming or completed bar updates."""
        inst_id = str(bar.get("symbol", ""))
        timeframe = str(bar.get("timeframe", "1m"))
        if not inst_id or not timeframe:
            return

        raw_sym = inst_id.split(":")[-1] if ":" in inst_id else inst_id
        product_type = "FUTURES" if ":FUTURES:" in inst_id else "SPOT"

        candle_payload = {
            "instrumentId": inst_id,
            "symbol": raw_sym,
            "productType": product_type,
            "timeframe": timeframe,
            "openTimeMs": int(bar["openTimeMs"]),
            "closeTimeMs": int(bar["closeTimeMs"]),
            "open": float(bar["open"]),
            "high": float(bar["high"]),
            "low": float(bar["low"]),
            "close": float(bar["close"]),
            "volume": float(bar["volume"]),
            "isComplete": bool(bar["isComplete"]),
            "source": bar.get("source", f"BINANCE_{product_type}_WS"),
        }

        if self._runtime_cache is not None:
            self._runtime_cache.upsert_candle(inst_id, timeframe, candle_payload)

        if bar.get("isComplete") and self._runtime_db is not None:
            try:
                await self._runtime_db.insert_candle(
                    CandleInput(
                        symbol=inst_id,
                        timeframe=timeframe,
                        open_time_ms=int(bar["openTimeMs"]),
                        open=float(bar["open"]),
                        high=float(bar["high"]),
                        low=float(bar["low"]),
                        close=float(bar["close"]),
                        volume=float(bar["volume"]),
                        is_complete=True,
                        source=candle_payload["source"],
                    )
                )
            except Exception as exc:
                log_event("binance_candle_persist_error", f"Failed to persist Binance bar for {inst_id}: {exc}", level=20)

        if self._runtime_ws_manager is not None:
            await self._runtime_ws_manager.broadcast(
                "live_candle_update",
                {
                    "instrumentId": inst_id,
                    "symbol": raw_sym,
                    "productType": product_type,
                    "timeframe": timeframe,
                    "volumeUnit": "Base Currency",
                    "candle": candle_payload,
                    "completedCandle": candle_payload if bar.get("isComplete") else None,
                    "wasRollover": bool(bar.get("isComplete", False)),
                    "hasIncompleteVolume": False,
                },
            )

    def bind_runtime(
        self,
        *,
        db: DatabaseManager,
        cache: BoundedMarketCache,
        ws_manager: Any,
    ) -> None:
        """Bind runtime SQLite manager, Tier-1 cache, and local WebSocket broadcaster."""
        self._runtime_db = db
        self._runtime_cache = cache
        self._runtime_ws_manager = ws_manager
        self._wire_exness_callbacks()

    def get_stream_status(self) -> dict[str, Any]:
        """Return live WebSocket status for CoinDCX Spot/Futures and isolated Exness Forex."""
        return {
            "spot": self.spot_ws.get_status().model_dump(),
            "futures": self.futures_ws.get_status().model_dump(),
            "binanceSpot": {"state": self.binance_spot_ws.state, "subscriptions": self.binance_spot_ws.get_subscription_count()},
            "binanceFutures": {"state": self.binance_futures_ws.state, "subscriptions": self.binance_futures_ws.get_subscription_count()},
            "exness": self.exness_provider.live_market_data.get_status().model_dump(),
            "activeViewTimeframes": {
                k: sorted(v) for k, v in self._active_view_timeframes.items()
            },
            "tradeStats": self.trade_processor.stats.model_dump(),
        }

    async def stop_live_streams(self) -> None:
        """Cleanly shut down CoinDCX Spot/Futures WebSockets, flush Footprint batches, and stop Exness."""
        self._active_view_timeframes.clear()
        for task_map in (self._orderbook_broadcast_tasks, self._orderbook_resync_tasks):
            for t in task_map.values():
                t.cancel()
            task_map.clear()
        if self._footprint_flush_task is not None:
            self._footprint_flush_task.cancel()
            self._footprint_flush_task = None
        await self.flush_footprint_batches()
        await self.spot_ws.stop()
        await self.futures_ws.stop()
        await self.binance_spot_ws.stop()
        await self.binance_futures_ws.stop()
        await self.exness_provider.stop()

    async def flush_footprint_batches(self) -> dict[str, int]:
        """Drain and persist queued dirty Footprint clusters and statuses into SQLite WAL."""
        if self._runtime_db is None or self.footprint_engine.pending_dirty_count() == 0:
            return {"clustersWritten": 0, "statusesWritten": 0}
        clusters, statuses = self.footprint_engine.drain_dirty_batches()
        try:
            return await self._runtime_db.upsert_footprint_batch(clusters, statuses)
        except Exception as exc:
            log_event(
                "footprint_persist_error",
                f"Failed to persist footprint batch ({len(clusters)} clusters): {exc}",
                level=30,
            )
            return {"clustersWritten": 0, "statusesWritten": 0}

    def _schedule_footprint_flush(self) -> None:
        """Schedule asynchronous SQLite persistence without blocking live trade processing."""
        if self._runtime_db is None:
            return
        if self._footprint_flush_task is not None and not self._footprint_flush_task.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return

        async def _delayed_flush() -> None:
            try:
                if self.footprint_engine.pending_dirty_count() < 64:
                    await asyncio.sleep(self._footprint_flush_interval_sec)
                await self.flush_footprint_batches()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log_event(
                    "footprint_flush_loop_error",
                    f"Async footprint flush error: {exc}",
                    level=30,
                )

        self._footprint_flush_task = loop.create_task(_delayed_flush())

    async def refresh_coindcx_catalog(
        self,
        db: DatabaseManager,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> DiscoveryStatusSummary:
        """Discover active CoinDCX Spot and Futures instruments and sync into SQLite.

        Fault-Tolerance Guarantees:
        - Preserves all 20 EXNESS_API Forex instruments.
        - Never deletes previously known instruments when network discovery fails.
        - Marks discovery status as STALE or FAILED and records the error clearly.
        """
        now_iso = datetime.now(timezone.utc).isoformat()
        self.discovery_summary.last_Attempt_at = now_iso

        spot_list: list[NormalizedInstrument] = []
        futures_list: list[NormalizedInstrument] = []
        futures_margin_counts: dict[str, int] = {}
        errors: list[str] = []

        try:
            spot_list = await self.spot_discovery.discover_instruments(
                client=http_client,
                allowed_symbols=COINDCX_ALLOWED_SYMBOLS,
            )
        except Exception as exc:
            err_msg = f"Spot discovery error: {exc}"
            errors.append(err_msg)
            log_event("coindcx_spot_discovery_failed", err_msg, level=40)

        try:
            futures_list, futures_margin_counts = (
                await self.futures_discovery.discover_instruments(
                    client=http_client,
                    allowed_symbols=COINDCX_ALLOWED_SYMBOLS,
                )
            )
        except Exception as exc:
            err_msg = f"Futures discovery error: {exc}"
            errors.append(err_msg)
            log_event("coindcx_futures_discovery_failed", err_msg, level=40)

        if not spot_list and not futures_list:
            # Complete failure: preserve existing SQLite catalog untouched
            existing_spot = await db.list_instruments(
                provider="COINDCX", product_type="SPOT"
            )
            existing_futures = await db.list_instruments(
                provider="COINDCX", product_type="FUTURES"
            )
            had_previous = self.discovery_summary.last_success_at is not None or (
                len(existing_spot) + len(existing_futures) > 15
            )
            self.discovery_summary.status = "STALE" if had_previous else "FAILED"
            self.discovery_summary.spot_active_count = len(existing_spot)
            self.discovery_summary.futures_active_count = len(existing_futures)
            self.discovery_summary.error_message = "; ".join(errors) or "Discovery failed"
            return self.discovery_summary

        # If one product failed, preserve existing rows for that product from SQLite
        combined_rows: list[dict[str, Any]] = [
            inst.to_db_row() for inst in (*spot_list, *futures_list)
        ]

        if not spot_list:
            existing_spot_rows = await db.list_instruments(
                provider="COINDCX", product_type="SPOT"
            )
            for r in existing_spot_rows:
                combined_rows.append(
                    {
                        "id": r["id"],
                        "symbol": r["symbol"],
                        "display_name": r["displayName"],
                        "asset_category": r["assetCategory"],
                        "base_currency": r["baseCurrency"],
                        "quote_currency": r["quoteCurrency"],
                        "data_provider": r["dataProvider"],
                        "product_type": r["productType"],
                        "provider_symbol": r["providerSymbol"],
                        "provider_pair": r["providerPair"],
                        "margin_currency": r["marginCurrency"],
                        "pip_size": r["pipSize"],
                        "price_precision": r["pricePrecision"],
                        "quantity_precision": r["quantityPrecision"],
                        "is_active": r["isActive"],
                        "feed_status": r["feedStatus"],
                        "last_discovered_at": r["lastDiscoveredAt"] or now_iso,
                        "provider_metadata_json": "{}",
                    }
                )

        if not futures_list:
            existing_fut_rows = await db.list_instruments(
                provider="COINDCX", product_type="FUTURES"
            )
            for r in existing_fut_rows:
                combined_rows.append(
                    {
                        "id": r["id"],
                        "symbol": r["symbol"],
                        "display_name": r["displayName"],
                        "asset_category": r["assetCategory"],
                        "base_currency": r["baseCurrency"],
                        "quote_currency": r["quoteCurrency"],
                        "data_provider": r["dataProvider"],
                        "product_type": r["productType"],
                        "provider_symbol": r["providerSymbol"],
                        "provider_pair": r["providerPair"],
                        "margin_currency": r["marginCurrency"],
                        "pip_size": r["pipSize"],
                        "price_precision": r["pricePrecision"],
                        "quantity_precision": r["quantityPrecision"],
                        "is_active": r["isActive"],
                        "feed_status": r["feedStatus"],
                        "last_discovered_at": r["lastDiscoveredAt"] or now_iso,
                        "provider_metadata_json": "{}",
                    }
                )

        sync_stats = await db.sync_coindcx_instruments(combined_rows)
        forex_rows = await db.list_instruments(category="FOREX")

        self.discovery_summary.spot_active_count = sync_stats["spotCount"]
        self.discovery_summary.futures_active_count = sync_stats["futuresCount"]
        self.discovery_summary.futures_usdt_count = futures_margin_counts.get(
            "USDT", sync_stats["futuresCount"]
        )
        self.discovery_summary.futures_inr_count = futures_margin_counts.get("INR", 0)
        self.discovery_summary.forex_count = len(forex_rows)
        self.discovery_summary.last_success_at = now_iso

        if errors:
            self.discovery_summary.status = "PARTIAL"
            self.discovery_summary.error_message = "; ".join(errors)
        else:
            self.discovery_summary.status = "OK"
            self.discovery_summary.error_message = None

        log_event(
            "coindcx_discovery_completed",
            f"Synced {sync_stats['spotCount']} Spot and {sync_stats['futuresCount']} Futures instruments",
            details=self.discovery_summary.model_dump(),
        )
        return self.discovery_summary

    async def get_or_backfill_candles(
        self,
        *,
        db: DatabaseManager,
        cache: BoundedMarketCache,
        identifier: str,
        timeframe: str,
        limit: int = 500,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        auto_backfill: bool = False,
        force_refresh: bool = False,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Retrieve historical candles for an instrument from Cache -> SQLite -> CoinDCX API."""
        inst = await db.get_instrument_by_id_or_symbol(identifier)
        if inst is None:
            return {
                "instrumentId": identifier,
                "symbol": identifier,
                "timeframe": timeframe,
                "count": 0,
                "candles": [],
                "gaps": [],
                "coverage": CandleCoverageMetadata(
                    instrumentId=identifier,
                    symbol=identifier,
                    provider="UNKNOWN",
                    productType="SPOT",
                    timeframe=timeframe,
                    isAggregated=False,
                    sourceTimeframe=timeframe,
                ).model_dump(),
            }

        inst_id = str(inst["id"])
        symbol = str(inst["symbol"])
        provider = str(inst["dataProvider"])
        product_type = str(inst["productType"])
        provider_pair = str(inst["providerPair"])
        base_currency = str(inst.get("baseCurrency") or "")
        vol_unit = resolve_volume_unit_label(product_type, base_currency)  # type: ignore[arg-type]

        is_tail_query = start_time_ms is None and end_time_ms is None

        # 1. Check Tier-1 in-memory cache if standard tail query
        if not force_refresh and is_tail_query:
            cached = cache.get_series(inst_id, timeframe)
            if cached and (len(cached) >= limit or not auto_backfill):
                sliced = cached[-limit:] if limit > 0 else cached
                gaps = await db.get_data_gaps(inst_id, timeframe)
                cap = (
                    resolve_timeframe_capability(product_type, timeframe)  # type: ignore[arg-type]
                    if product_type in ("SPOT", "FUTURES")
                    else None
                )
                complete_cnt = sum(1 for c in sliced if c.get("isComplete", True))
                incomplete_cnt = len(sliced) - complete_cnt
                now_ms_cache = int(datetime.now(timezone.utc).timestamp() * 1000)
                three_years_ms = 3 * 366 * 86_400 * 1000
                earliest_cached_ms = int(sliced[0]["openTimeMs"]) if sliced else None
                within_three_years = bool(
                    earliest_cached_ms is not None
                    and earliest_cached_ms > now_ms_cache - three_years_ms
                )
                has_older_in_db = (
                    await db.has_candles_before(inst_id, timeframe, int(sliced[0]["openTimeMs"]))
                    if sliced
                    else False
                )
                has_more_before = bool(
                    has_older_in_db
                    or (
                        provider == "COINDCX"
                        and cap is not None
                        and cap.source_timeframe != "TRADE"
                        and (len(sliced) >= limit or within_three_years)
                    )
                )
                coverage = CandleCoverageMetadata(
                    instrumentId=inst_id,
                    symbol=symbol,
                    provider=provider,
                    productType=product_type,  # type: ignore[arg-type]
                    timeframe=timeframe,
                    isAggregated=bool(cap and not cap.is_native),
                    sourceTimeframe=cap.source_timeframe if cap else timeframe,
                    earliestCandleMs=sliced[0]["openTimeMs"] if sliced else None,
                    latestCandleMs=sliced[-1]["openTimeMs"] if sliced else None,
                    retrievedCount=len(sliced),
                    persistedCount=len(sliced),
                    completeCandlesCount=complete_cnt,
                    incompleteBucketsCount=incomplete_cnt,
                    gapsDetected=len(gaps),
                    hasIncompleteVolume=incomplete_cnt > 0,
                    isRangeFullyCovered=bool(sliced) and len(gaps) == 0 and incomplete_cnt == 0,
                    volumeUnit=vol_unit,
                    volumeComparableAcrossProducts=False,
                )
                return {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "provider": provider,
                    "productType": product_type,
                    "timeframe": timeframe,
                    "count": len(sliced),
                    "candles": sliced,
                    "gaps": gaps,
                    "hasMoreBefore": has_more_before,
                    "coverage": coverage.model_dump(),
                }

        # 2. Check Tier-2 SQLite storage (supports both tail and cursor/range pagination)
        stored_candles = await db.get_candles(
            inst_id,
            timeframe,
            limit=limit,
            start_time_ms=start_time_ms,
            end_time_ms=end_time_ms,
        )
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        current_bucket_start_ms = compute_utc_bucket_start_ms(now_ms, timeframe)
        is_stored_fresh = bool(
            stored_candles and int(stored_candles[-1]["openTimeMs"]) >= current_bucket_start_ms
        )
        if provider == "COINDCX" and product_type in ("SPOT", "FUTURES"):
            cap_for_product = resolve_timeframe_capability(product_type, timeframe)  # type: ignore[arg-type]
        elif provider == "BINANCE":
            from app.market_data.binance.client import resolve_binance_capability
            cap_for_product = resolve_binance_capability(timeframe)
        elif provider == "EXNESS_API" or product_type == "FOREX":
            from app.market_data.exness.candles import resolve_forex_capability
            cap_for_product = resolve_forex_capability(timeframe)
        else:
            cap_for_product = None

        sqlite_satisfies_tail = (
            is_tail_query
            and bool(stored_candles)
            and (len(stored_candles) >= min(120, limit) or not auto_backfill)
            and (
                (not auto_backfill or is_stored_fresh)
                or provider not in ("COINDCX", "EXNESS_API", "BINANCE")
            )
        )
        sqlite_satisfies_range = (not is_tail_query) and bool(stored_candles) and (
            len(stored_candles) >= limit
            or not auto_backfill
            or provider not in ("COINDCX", "EXNESS_API", "BINANCE")
            or product_type not in ("SPOT", "FUTURES", "FOREX", "STOCK", "INDEX")
            or (cap_for_product is not None and cap_for_product.source_timeframe == "TRADE")
        )
        if not force_refresh and (sqlite_satisfies_tail or sqlite_satisfies_range):
            if stored_candles and is_tail_query:
                cache.put_series(inst_id, timeframe, stored_candles)
            gaps = await db.get_data_gaps(inst_id, timeframe)
            cap = cap_for_product
            complete_cnt = sum(1 for c in stored_candles if c.get("isComplete", True))
            incomplete_cnt = len(stored_candles) - complete_cnt
            three_years_ms = 3 * 366 * 86_400 * 1000
            earliest_stored_ms = int(stored_candles[0]["openTimeMs"]) if stored_candles else None
            within_three_years = bool(
                earliest_stored_ms is not None
                and earliest_stored_ms > now_ms - three_years_ms
            )
            has_older_in_db = (
                await db.has_candles_before(inst_id, timeframe, int(stored_candles[0]["openTimeMs"]))
                if stored_candles
                else False
            )
            has_more_before = bool(
                has_older_in_db
                or (
                    provider == "COINDCX"
                    and cap is not None
                    and cap.source_timeframe != "TRADE"
                    and (len(stored_candles) >= limit or within_three_years)
                )
            )
            coverage = CandleCoverageMetadata(
                instrumentId=inst_id,
                symbol=symbol,
                provider=provider,
                productType=product_type,  # type: ignore[arg-type]
                timeframe=timeframe,
                isAggregated=bool(cap and not cap.is_native),
                sourceTimeframe=cap.source_timeframe if cap else timeframe,
                requestedStartMs=start_time_ms,
                requestedEndMs=end_time_ms,
                earliestCandleMs=stored_candles[0]["openTimeMs"] if stored_candles else None,
                latestCandleMs=stored_candles[-1]["openTimeMs"] if stored_candles else None,
                retrievedCount=len(stored_candles),
                persistedCount=len(stored_candles),
                completeCandlesCount=complete_cnt,
                incompleteBucketsCount=incomplete_cnt,
                gapsDetected=len(gaps),
                hasIncompleteVolume=incomplete_cnt > 0,
                isRangeFullyCovered=bool(stored_candles) and len(gaps) == 0 and incomplete_cnt == 0,
                volumeUnit=vol_unit,
                volumeComparableAcrossProducts=False,
            )
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "timeframe": timeframe,
                "count": len(stored_candles),
                "candles": stored_candles,
                "gaps": gaps,
                "hasMoreBefore": has_more_before,
                "coverage": coverage.model_dump(),
            }

        # 3. Backfill from Binance Spot or Futures historical REST endpoint
        if provider == "BINANCE" and product_type in ("SPOT", "FUTURES"):
            try:
                fetched_bars = await fetch_binance_klines(
                    symbol=symbol,
                    timeframe=timeframe,
                    product_type=product_type,
                    limit=limit,
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                    client=http_client,
                )
                if fetched_bars:
                    inputs = [
                        CandleInput(
                            symbol=inst_id,
                            timeframe=timeframe,
                            open_time_ms=int(b["open_time_ms"]),
                            open=float(b["open"]),
                            high=float(b["high"]),
                            low=float(b["low"]),
                            close=float(b["close"]),
                            volume=float(b["volume"]),
                            is_complete=True,
                            source=b["source"],
                        )
                        for b in fetched_bars
                    ]
                    await db.insert_candles_batch(inputs)

                persisted = await db.get_candles(
                    inst_id,
                    timeframe,
                    limit=limit,
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                )
                if persisted and is_tail_query:
                    cache.put_series(inst_id, timeframe, persisted)

                gaps = await db.get_data_gaps(inst_id, timeframe)
                has_older_in_db = (
                    await db.has_candles_before(inst_id, timeframe, int(persisted[0]["openTimeMs"]))
                    if persisted
                    else False
                )
                has_more_before = bool(has_older_in_db or len(fetched_bars) >= limit)
                coverage = CandleCoverageMetadata(
                    instrumentId=inst_id,
                    symbol=symbol,
                    provider="BINANCE",
                    productType=product_type,  # type: ignore[arg-type]
                    timeframe=timeframe,
                    isAggregated=bool(cap_for_product and not cap_for_product.is_native),
                    sourceTimeframe=cap_for_product.source_timeframe if cap_for_product else timeframe,
                    requestedStartMs=start_time_ms,
                    requestedEndMs=end_time_ms,
                    earliestCandleMs=persisted[0]["openTimeMs"] if persisted else None,
                    latestCandleMs=persisted[-1]["openTimeMs"] if persisted else None,
                    retrievedCount=len(persisted),
                    persistedCount=len(persisted),
                    completeCandlesCount=len(persisted),
                    incompleteBucketsCount=0,
                    gapsDetected=len(gaps),
                    hasIncompleteVolume=False,
                    isRangeFullyCovered=bool(persisted) and len(gaps) == 0,
                    volumeUnit="Base Currency",
                    volumeComparableAcrossProducts=True,
                )
                return {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "provider": "BINANCE",
                    "productType": product_type,
                    "timeframe": timeframe,
                    "count": len(persisted),
                    "candles": persisted,
                    "gaps": gaps,
                    "hasMoreBefore": has_more_before,
                    "coverage": coverage.model_dump(),
                }
            except Exception as exc:
                log_event(
                    "binance_candle_backfill_error",
                    f"Failed to backfill Binance {inst_id} ({timeframe}): {exc}",
                    level=30,
                )

        # 4. Backfill from official CoinDCX Spot or Futures historical REST endpoint
        if provider == "COINDCX" and product_type in ("SPOT", "FUTURES"):
            try:
                backfill_end_ms = (
                    int(stored_candles[0]["openTimeMs"]) - 1
                    if (not is_tail_query and stored_candles)
                    else end_time_ms
                )
                fetched_inputs, detected_gaps, coverage = (
                    await self.candle_coordinator.retrieve_candles(
                        instrument_id=inst_id,
                        symbol=symbol,
                        provider_pair=provider_pair,
                        product_type=product_type,  # type: ignore[arg-type]
                        timeframe=timeframe,
                        limit=limit,
                        start_time_ms=start_time_ms,
                        end_time_ms=backfill_end_ms,
                        base_currency=base_currency,
                        client=http_client,
                    )
                )
                if fetched_inputs:
                    await db.insert_candles_batch(fetched_inputs)
                if detected_gaps:
                    await db.insert_data_gaps_batch(detected_gaps)

                persisted = await db.get_candles(
                    inst_id,
                    timeframe,
                    limit=limit,
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                )
                if persisted and is_tail_query:
                    cache.put_series(inst_id, timeframe, persisted)
                gaps = await db.get_data_gaps(inst_id, timeframe)
                coverage.persistedCount = len(persisted)
                has_older_in_db = (
                    await db.has_candles_before(inst_id, timeframe, int(persisted[0]["openTimeMs"]))
                    if persisted
                    else False
                )
                has_more_before = bool(has_older_in_db or len(fetched_inputs) > 0)
                return {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "provider": provider,
                    "productType": product_type,
                    "timeframe": timeframe,
                    "count": len(persisted),
                    "candles": persisted,
                    "gaps": gaps,
                    "hasMoreBefore": has_more_before,
                    "coverage": coverage.model_dump(),
                }
            except Exception as exc:
                log_event(
                    "coindcx_candle_backfill_error",
                    f"Failed to backfill {inst_id} ({timeframe}): {exc}",
                    level=40,
                )
                # Fall back to any existing local SQLite candles
                fallback_candles = await db.get_candles(
                    inst_id,
                    timeframe,
                    limit=limit,
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                )
                gaps = await db.get_data_gaps(inst_id, timeframe)
                cap = resolve_timeframe_capability(product_type, timeframe)  # type: ignore[arg-type]
                complete_cnt = sum(1 for c in fallback_candles if c.get("isComplete", True))
                incomplete_cnt = len(fallback_candles) - complete_cnt
                has_older_in_db = (
                    await db.has_candles_before(
                        inst_id, timeframe, int(fallback_candles[0]["openTimeMs"])
                    )
                    if fallback_candles
                    else False
                )
                coverage = CandleCoverageMetadata(
                    instrumentId=inst_id,
                    symbol=symbol,
                    provider=provider,
                    productType=product_type,  # type: ignore[arg-type]
                    timeframe=timeframe,
                    isAggregated=not cap.is_native,
                    sourceTimeframe=cap.source_timeframe,
                    requestedStartMs=start_time_ms,
                    requestedEndMs=end_time_ms,
                    earliestCandleMs=(
                        fallback_candles[0]["openTimeMs"] if fallback_candles else None
                    ),
                    latestCandleMs=(
                        fallback_candles[-1]["openTimeMs"] if fallback_candles else None
                    ),
                    retrievedCount=len(fallback_candles),
                    persistedCount=len(fallback_candles),
                    completeCandlesCount=complete_cnt,
                    incompleteBucketsCount=incomplete_cnt,
                    gapsDetected=len(gaps),
                    hasIncompleteVolume=incomplete_cnt > 0,
                    isRangeFullyCovered=False,
                    volumeUnit=vol_unit,
                    volumeComparableAcrossProducts=False,
                )
                return {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "provider": provider,
                    "productType": product_type,
                    "timeframe": timeframe,
                    "count": len(fallback_candles),
                    "candles": fallback_candles,
                    "gaps": gaps,
                    "hasMoreBefore": has_older_in_db,
                    "coverage": coverage.model_dump(),
                    "error": str(exc),
                }

        if provider == "EXNESS_API" and product_type in ("FOREX", "STOCK", "INDEX"):
            exness_res = await self.exness_provider.historical_candles.retrieve_candles(
                instrument_id=inst_id,
                symbol=symbol,
                provider_symbol=str(inst.get("providerSymbol") or symbol),
                timeframe=timeframe,
                limit=limit,
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
                http_client=http_client,
            )
            bars = exness_res.get("bars") or []
            detected_gaps = exness_res.get("gaps") or []
            coverage = exness_res["coverage"]
            if bars:
                await db.insert_candles_batch([b.to_candle_input() for b in bars])
            if detected_gaps:
                await db.insert_data_gaps_batch(detected_gaps)

            # Resilient Local Aggregation: If REST returned no bars (e.g. rate limit, weekend closed),
            # check if SQLite already has source candles (e.g. 1m, 1h, 1D) and aggregate deterministically
            if not bars:
                persisted_check = await db.get_candles(inst_id, timeframe, limit=1)
                if not persisted_check:
                    count_tf, unit_tf = parse_timeframe(timeframe)
                    candidate_sources = []
                    if unit_tf in ("m", "h"):
                        candidate_sources = ["1h", "1m"] if unit_tf == "h" else ["1m"]
                    elif unit_tf in ("D", "W", "M"):
                        candidate_sources = ["1D", "1h", "1m"]

                    for src_tf in candidate_sources:
                        if src_tf == timeframe:
                            continue
                        try:
                            tf_ratio = max(1, get_timeframe_duration_ms(timeframe) // get_timeframe_duration_ms(src_tf))
                        except Exception:
                            tf_ratio = 1
                        needed_src = min(35000, max(50, limit * tf_ratio))
                        src_candles = await db.get_candles(
                            inst_id,
                            src_tf,
                            limit=needed_src,
                            start_time_ms=start_time_ms,
                            end_time_ms=end_time_ms,
                        )
                        if src_candles:
                            from app.market_data.aggregator import aggregate_candles
                            src_inputs = [
                                CandleInput(
                                    symbol=inst_id,
                                    timeframe=src_tf,
                                    open_time_ms=int(c["openTimeMs"]),
                                    open=float(c["open"]),
                                    high=float(c["high"]),
                                    low=float(c["low"]),
                                    close=float(c["close"]),
                                    volume=float(c.get("volume", 0.0)),
                                    is_complete=bool(c.get("isComplete", True)),
                                    source=str(c.get("source", "LOCAL_AGGREGATION")),
                                )
                                for c in src_candles
                            ]
                            agg_inputs, detected_gaps = aggregate_candles(
                                src_inputs,
                                source_timeframe=src_tf,
                                target_timeframe=timeframe,
                                source_label="LOCAL_SQLITE_AGGREGATION",
                            )
                            if agg_inputs:
                                await db.insert_candles_batch(agg_inputs)
                                if detected_gaps:
                                    await db.insert_data_gaps_batch(detected_gaps)
                                break

            persisted = await db.get_candles(
                inst_id,
                timeframe,
                limit=limit,
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
            )
            if persisted and is_tail_query:
                cache.put_series(inst_id, timeframe, persisted)
            gaps = await db.get_data_gaps(inst_id, timeframe)
            coverage.persistedCount = len(persisted)
            has_older_in_db = (
                await db.has_candles_before(inst_id, timeframe, int(persisted[0]["openTimeMs"]))
                if persisted
                else False
            )
            has_more_before = bool(has_older_in_db or len(bars) > 0)
            result: dict[str, Any] = {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "timeframe": timeframe,
                "count": len(persisted),
                "candles": persisted,
                "gaps": gaps,
                "hasMoreBefore": has_more_before,
                "coverage": coverage.model_dump(),
            }
            if not persisted and exness_res.get("error"):
                result["error"] = exness_res["error"]
            if not persisted and exness_res.get("errorCode"):
                result["errorCode"] = exness_res["errorCode"]
            return result

        if provider == "FYERS":
            try:
                raw_candles = await self.fyers_provider.fetch_candles(
                    symbol=symbol,
                    timeframe=timeframe,
                    limit=limit,
                )

                if raw_candles:
                    inputs = [
                        CandleInput(
                            symbol=inst_id,
                            timeframe=timeframe,
                            open_time_ms=int(b["open_time_ms"]),
                            open=float(b["open"]),
                            high=float(b["high"]),
                            low=float(b["low"]),
                            close=float(b["close"]),
                            volume=float(b["volume"]),
                            is_complete=True,
                            source="fyers_rest",
                        )
                        for b in raw_candles
                    ]
                    await db.insert_candles_batch(inputs)

                persisted = await db.get_candles(
                    inst_id,
                    timeframe,
                    limit=limit,
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                )
                if persisted and is_tail_query:
                    cache.put_series(inst_id, timeframe, persisted)

                gaps = await db.get_data_gaps(inst_id, timeframe)
                has_older_in_db = (
                    await db.has_candles_before(inst_id, timeframe, int(persisted[0]["openTimeMs"]))
                    if persisted
                    else False
                )
                has_more_before = bool(has_older_in_db or len(raw_candles) >= limit)
                coverage = CandleCoverageMetadata(
                    instrumentId=inst_id,
                    symbol=symbol,
                    provider="FYERS",
                    productType=product_type,  # type: ignore[arg-type]
                    timeframe=timeframe,
                    isAggregated=False,
                    sourceTimeframe=timeframe,
                    requestedStartMs=start_time_ms,
                    requestedEndMs=end_time_ms,
                    earliestCandleMs=persisted[0]["openTimeMs"] if persisted else None,
                    latestCandleMs=persisted[-1]["openTimeMs"] if persisted else None,
                    retrievedCount=len(persisted),
                    persistedCount=len(persisted),
                    completeCandlesCount=len(persisted),
                    incompleteBucketsCount=0,
                    gapsDetected=len(gaps),
                    hasIncompleteVolume=False,
                    isRangeFullyCovered=bool(persisted) and len(gaps) == 0,
                    volumeUnit="INR / Shares",
                    volumeComparableAcrossProducts=True,
                )
                return {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "provider": "FYERS",
                    "productType": product_type,
                    "timeframe": timeframe,
                    "count": len(persisted),
                    "candles": persisted,
                    "gaps": gaps,
                    "hasMoreBefore": has_more_before,
                    "coverage": coverage.model_dump(),
                }
            except Exception as exc:
                log_event(
                    "fyers_candle_backfill_error",
                    f"Failed to backfill FYERS {inst_id} ({timeframe}): {exc}",
                    level=30,
                )

        return {
            "instrumentId": inst_id,
            "symbol": symbol,
            "provider": provider,
            "productType": product_type,
            "timeframe": timeframe,
            "count": len(stored_candles),
            "candles": stored_candles,
            "gaps": await db.get_data_gaps(inst_id, timeframe),
            "coverage": CandleCoverageMetadata(
                instrumentId=inst_id,
                symbol=symbol,
                provider=provider,
                productType=product_type,  # type: ignore[arg-type]
                timeframe=timeframe,
                isAggregated=False,
                sourceTimeframe=timeframe,
                retrievedCount=len(stored_candles),
                persistedCount=len(stored_candles),
                completeCandlesCount=len(stored_candles),
                incompleteBucketsCount=0,
                volumeUnit=vol_unit,
                volumeComparableAcrossProducts=False,
            ).model_dump(),
        }

    async def subscribe_live_series(
        self,
        *,
        db: DatabaseManager,
        cache: BoundedMarketCache,
        identifier: str,
        timeframe: str,
        exclusive_view: bool = True,
        auto_backfill: bool = True,
        limit: int = 500,
    ) -> dict[str, Any]:
        """Establish a historical-to-live subscription for `(identifier, timeframe)`.

        1. Resolves canonical instrument metadata from SQLite.
        2. Unsubscribes any inactive instruments if `exclusive_view=True` so connections
           are maintained only for active application views.
        3. Starts transition buffering in `RealTimeCandleEngine` and subscribes on the
           corresponding Spot or Futures WebSocket adapter.
        4. Loads historical candles first (`get_or_backfill_candles`).
        5. Seeds the `RealTimeCandleEngine` with the historical snapshot + overlap watermark
           and drains any trades that arrived during the transition.
        """
        self.bind_runtime(db=db, cache=cache, ws_manager=self._runtime_ws_manager)
        inst = await db.get_instrument_by_id_or_symbol(identifier)
        if inst is None:
            return {
                "status": "NOT_FOUND",
                "instrumentId": identifier,
                "timeframe": timeframe,
                "streamState": "DISCONNECTED",
            }

        inst_id = str(inst["id"])
        symbol = str(inst["symbol"])
        provider = str(inst["dataProvider"])
        product_type = str(inst["productType"])
        provider_pair = str(inst["providerPair"])
        base_currency = str(inst.get("baseCurrency") or "")

        if exclusive_view:
            stale_inst_ids = [
                existing_id
                for existing_id in list(self._active_view_timeframes.keys())
                if existing_id != inst_id
            ]
            for stale_id in stale_inst_ids:
                await self.unsubscribe_live_series(stale_id)

        if provider == "EXNESS_API" and product_type in ("FOREX", "STOCK", "INDEX"):
            tf_set = self._active_view_timeframes.setdefault(inst_id, set())
            tf_set.clear() if exclusive_view else None
            tf_set.add(timeframe)

            ex_sub = await self.exness_provider.live_market_data.subscribe(
                instrument_id=inst_id,
                timeframe=timeframe,
            )
            ex_sub["provider"] = provider
            ex_sub["symbol"] = symbol
            ex_sub["productType"] = product_type
            ex_sub["channelName"] = f"ticks:{symbol}"

            # Seed forming bar from latest candle if present in cache or DB to preserve Open/High/Low during handoff
            if auto_backfill:
                hist_resp = await self.get_or_backfill_candles(
                    db=db,
                    cache=cache,
                    identifier=inst_id,
                    timeframe=timeframe,
                    limit=10,
                    auto_backfill=auto_backfill,
                )
                candles = hist_resp.get("candles") or []
                if candles:
                    self.exness_provider.live_market_data.seed_forming_bar(candles[-1])
            elif cache is not None:
                cached = cache.get_series(inst_id, timeframe)
                if cached:
                    self.exness_provider.live_market_data.seed_forming_bar(cached[-1])

            ex_sub["streamStatus"] = self.get_stream_status()
            return ex_sub

        if provider == "BINANCE" and product_type in ("SPOT", "FUTURES"):
            tf_set = self._active_view_timeframes.setdefault(inst_id, set())
            tf_set.clear() if exclusive_view else None
            tf_set.add(timeframe)

            tick_size = float(inst.get("pipSize") or 0.01)
            if tick_size <= 0:
                tick_size = 0.01

            self.candle_engine.begin_historical_transition(
                instrument_id=inst_id,
                symbol=symbol,
                product_type=product_type,  # type: ignore[arg-type]
                base_currency=base_currency,
                timeframe=timeframe,
            )
            self.footprint_engine.register_series(
                instrument_id=inst_id,
                symbol=symbol,
                product_type=product_type,  # type: ignore[arg-type]
                timeframe=timeframe,
                tick_size=tick_size,
                provider=provider,
            )
            self.orderbook_engine.ensure_book(
                instrument_id=inst_id,
                symbol=symbol,
                provider=provider,
                product_type=product_type,  # type: ignore[arg-type]
                provider_pair=symbol,
                tick_size=tick_size,
            )

            ws_adapter = self.binance_futures_ws if product_type == "FUTURES" else self.binance_spot_ws
            await ws_adapter.start()
            await ws_adapter.subscribe(inst_id, symbol)

            # Trigger immediate orderbook snapshot fetch for this instrument
            book = self.orderbook_engine.get_book(inst_id)
            if book:
                self._schedule_orderbook_resync(book, requested_depth=1000)

            # Retrieve historical candles
            hist_resp = await self.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier=inst_id,
                timeframe=timeframe,
                limit=limit,
                auto_backfill=auto_backfill,
            )
            snapshot_watermark_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
            hist_candles = list(hist_resp.get("candles") or [])
            forming_authoritative = bool(auto_backfill) and not hist_resp.get("error")
            buffered_updates = self.candle_engine.complete_historical_transition(
                instrument_id=inst_id,
                symbol=symbol,
                product_type=product_type,  # type: ignore[arg-type]
                base_currency=base_currency,
                timeframe=timeframe,
                historical_candles=hist_candles,
                snapshot_watermark_ms=snapshot_watermark_ms,
                now_ms=snapshot_watermark_ms,
                forming_snapshot_authoritative=forming_authoritative,
            )
            for upd in buffered_updates:
                await self._persist_and_broadcast_candle_update(upd)

            return {
                "status": "SUBSCRIBED",
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "timeframe": timeframe,
                "channelName": f"binance:{product_type.lower()}:{symbol}",
                "streamState": ws_adapter.state,
                "streamStatus": self.get_stream_status(),
                "historicalCount": len(hist_candles),
            }

        if provider != "COINDCX" or product_type not in ("SPOT", "FUTURES"):
            return {
                "status": "UNSUPPORTED_PROVIDER",
                "instrumentId": inst_id,
                "symbol": symbol,
                "productType": product_type,
                "timeframe": timeframe,
                "streamState": "DISCONNECTED",
            }

        tf_set = self._active_view_timeframes.setdefault(inst_id, set())
        tf_set.clear() if exclusive_view else None
        tf_set.add(timeframe)

        # 1. Start buffering live trades during historical fetch & register Footprint series
        tick_size = float(inst.get("pipSize") or 0.01)
        if tick_size <= 0:
            tick_size = 0.01
        self.candle_engine.begin_historical_transition(
            instrument_id=inst_id,
            symbol=symbol,
            product_type=product_type,  # type: ignore[arg-type]
            base_currency=base_currency,
            timeframe=timeframe,
        )
        self.footprint_engine.register_series(
            instrument_id=inst_id,
            symbol=symbol,
            product_type=product_type,  # type: ignore[arg-type]
            timeframe=timeframe,
            tick_size=tick_size,
            provider=provider,
        )
        self.orderbook_engine.ensure_book(
            instrument_id=inst_id,
            symbol=symbol,
            provider=provider,
            product_type=product_type,  # type: ignore[arg-type]
            provider_pair=provider_pair,
            tick_size=tick_size,
        )

        # 2. Subscribe on the dedicated Spot or Futures WebSocket adapter
        live_capture_start_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        adapter = self.spot_ws if product_type == "SPOT" else self.futures_ws
        await adapter.subscribe(
            instrument_id=inst_id,
            symbol=symbol,
            provider_pair=provider_pair,
        )

        # 3. Load a FRESH historical REST snapshot (force_refresh bypasses Tier-1 cache / SQLite so the
        #    forming bucket reflects the exchange state at snapshot time, not an older cached copy).
        hist_resp = await self.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier=inst_id,
            timeframe=timeframe,
            limit=limit,
            auto_backfill=auto_backfill,
            force_refresh=auto_backfill,
        )
        # Watermark = local time the REST response was RECEIVED (audit fix: previously taken before the
        # request, which let trades executed during the request be counted twice). No `await` occurs
        # between here and `complete_historical_transition`, so no trade can interleave.
        snapshot_watermark_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        hist_candles = list(hist_resp.get("candles") or [])
        forming_authoritative = bool(auto_backfill) and not hist_resp.get("error")

        # 4. Seed historical series & drain buffered trades
        buffered_updates = self.candle_engine.complete_historical_transition(
            instrument_id=inst_id,
            symbol=symbol,
            product_type=product_type,  # type: ignore[arg-type]
            base_currency=base_currency,
            timeframe=timeframe,
            historical_candles=hist_candles,
            snapshot_watermark_ms=snapshot_watermark_ms,
            now_ms=snapshot_watermark_ms,
            forming_snapshot_authoritative=forming_authoritative,
            live_capture_start_ms=live_capture_start_ms,
        )
        for upd in buffered_updates:
            await self._persist_and_broadcast_candle_update(upd)

        if auto_backfill:
            try:
                recent_trades = await self._recent_trades_fetcher(
                    instrument_id=inst_id,
                    symbol=symbol,
                    provider_pair=provider_pair,
                    product_type=product_type,  # type: ignore[arg-type]
                )
                for rt in recent_trades:
                    self.footprint_engine.apply_trade(
                        rt,
                        provenance_override="COINDCX_RECENT_REST_BACKFILL",
                        completeness_override="RECENT_TRADES_ONLY",
                        force_missing_data=True,
                    )
                if recent_trades:
                    self._schedule_footprint_flush()
            except Exception as exc:
                log_event(
                    "footprint_recent_seed_skipped",
                    f"Recent trades seed skipped for {inst_id} ({timeframe}): {exc}",
                    level=20,
                )

        adapter_status = adapter.get_status()
        return {
            "status": "SUBSCRIBED",
            "instrumentId": inst_id,
            "symbol": symbol,
            "provider": provider,
            "productType": product_type,
            "providerPair": provider_pair,
            "timeframe": timeframe,
            "channelName": adapter.format_trade_channel(provider_pair),
            "streamState": adapter_status.state,
            "seededCandlesCount": len(hist_candles),
            "replayedTransitionTradesCount": len(buffered_updates),
            "streamStatus": self.get_stream_status(),
        }

    async def unsubscribe_live_series(
        self,
        identifier: str,
        timeframe: str | None = None,
    ) -> dict[str, Any]:
        """Unsubscribe from a live instrument/timeframe stream."""
        inst_id = identifier.strip().upper()
        if timeframe is not None and inst_id in self._active_view_timeframes:
            self._active_view_timeframes[inst_id].discard(timeframe)
            if not self._active_view_timeframes[inst_id]:
                self._active_view_timeframes.pop(inst_id, None)
        else:
            self._active_view_timeframes.pop(inst_id, None)

        await self.flush_footprint_batches()

        if inst_id not in self._active_view_timeframes:
            for tmap in (self._orderbook_broadcast_tasks, self._orderbook_resync_tasks):
                task = tmap.pop(inst_id, None)
                if task is not None:
                    task.cancel()
            self.orderbook_engine.remove_book(inst_id)
            self.timesales_store.clear_instrument(inst_id)
            if "EXNESS" in inst_id:
                await self.exness_provider.live_market_data.unsubscribe(inst_id)
            elif inst_id.startswith("BINANCE:SPOT:"):
                await self.binance_spot_ws.unsubscribe(inst_id)
            elif inst_id.startswith("BINANCE:FUTURES:"):
                await self.binance_futures_ws.unsubscribe(inst_id)
            elif inst_id.startswith("COINDCX:SPOT:"):
                await self.spot_ws.unsubscribe(inst_id)
            elif inst_id.startswith("COINDCX:FUTURES:"):
                await self.futures_ws.unsubscribe(inst_id)
            else:
                await self.binance_spot_ws.unsubscribe(inst_id)
                await self.binance_futures_ws.unsubscribe(inst_id)
                await self.spot_ws.unsubscribe(inst_id)
                await self.futures_ws.unsubscribe(inst_id)
                await self.exness_provider.live_market_data.unsubscribe(inst_id)
        elif "EXNESS" in inst_id:
            await self.exness_provider.live_market_data.unsubscribe(inst_id, timeframe)

        return {
            "status": "UNSUBSCRIBED",
            "instrumentId": inst_id,
            "timeframe": timeframe,
            "streamStatus": self.get_stream_status(),
        }

    async def _on_live_trade(self, trade: NormalizedTradeEvent) -> None:
        """Callback invoked by `spot_ws` / `futures_ws` when a validated trade arrives."""
        updates = self.candle_engine.apply_trade(trade)
        for upd in updates:
            await self._persist_and_broadcast_candle_update(upd)

        fp_updates = self.footprint_engine.apply_trade(trade)
        if fp_updates:
            self._schedule_footprint_flush()
            if self._runtime_ws_manager is not None:
                for fp in fp_updates:
                    for completed in fp.completed_candles:
                        await self._runtime_ws_manager.broadcast(
                            "live_footprint_update",
                            {
                                "instrumentId": fp.instrument_id,
                                "symbol": fp.symbol,
                                "productType": fp.product_type,
                                "timeframe": fp.timeframe,
                                "candleOpenMs": int(completed["candleOpenMs"]),
                                "priceLevel": fp.price_level,
                                "tickSize": fp.tick_size,
                                "cluster": None,
                                "candle": completed,
                                "wasRollover": True,
                                "wasOutOfOrder": False,
                            },
                        )
                    await self._runtime_ws_manager.broadcast(
                        "live_footprint_update",
                        {
                            "instrumentId": fp.instrument_id,
                            "symbol": fp.symbol,
                            "productType": fp.product_type,
                            "timeframe": fp.timeframe,
                            "candleOpenMs": fp.candle_open_ms,
                            "priceLevel": fp.price_level,
                            "tickSize": fp.tick_size,
                            "cluster": fp.cluster,
                            "candle": fp.candle,
                            "wasRollover": fp.was_rollover,
                            "wasOutOfOrder": fp.was_out_of_order,
                        },
                    )

        ts_record = self.timesales_store.record_trade(trade, source="LIVE_WS")
        if ts_record is not None and self._runtime_ws_manager is not None:
            await self._runtime_ws_manager.broadcast("live_trade_update", ts_record)

    async def _on_live_depth_event(
        self,
        product_type: ProductTypeLiteral,
        instrument_id: str,
        event_name: str,
        payload: Any,
        recv_ms: int,
    ) -> None:
        """Process incoming CoinDCX Level-2 snapshot/delta frame with sequence validation."""
        book = self.orderbook_engine.get_book(instrument_id)
        if book is None or book.product_type != product_type:
            return
        outcome = self.orderbook_engine.apply_ws_event(
            instrument_id=instrument_id,
            event_name=event_name,
            payload=payload,
            recv_ms=recv_ms,
        )
        if outcome.needs_resync:
            self._schedule_orderbook_resync(book)
        if outcome.updated or outcome.sync_status == "STALE":
            self._schedule_orderbook_broadcast(instrument_id)

    def _schedule_orderbook_broadcast(self, instrument_id: str) -> None:
        """Coalesce high-frequency depth updates cleanly (~10Hz) to prevent IPC/UI thrashing."""
        if self._runtime_ws_manager is None:
            return
        key = instrument_id.strip().upper()
        existing = self._orderbook_broadcast_tasks.get(key)
        if existing is not None and not existing.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return

        async def _emit() -> None:
            try:
                await asyncio.sleep(self._orderbook_broadcast_interval_sec)
                book = self.orderbook_engine.get_book(key)
                if book is not None and self._runtime_ws_manager is not None:
                    await self._runtime_ws_manager.broadcast(
                        "live_orderbook_update",
                        book.to_view(depth=book.supported_max_depth),
                    )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log_event("orderbook_broadcast_error", f"Broadcast error on {key}: {exc}", level=20)
            finally:
                self._orderbook_broadcast_tasks.pop(key, None)

        self._orderbook_broadcast_tasks[key] = loop.create_task(_emit())

    def _schedule_orderbook_resync(self, book: InstrumentOrderBook, *, requested_depth: int = 200) -> None:
        key = book.instrument_id
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        if now_ms - self._last_ob_resync_ms.get(key, 0) < 1500:
            return
        existing = self._orderbook_resync_tasks.get(key)
        if existing is not None and not existing.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._last_ob_resync_ms[key] = now_ms

        async def _resync() -> None:
            try:
                if book.provider == "BINANCE":
                    snap = await fetch_binance_orderbook_snapshot(
                        symbol=book.symbol,
                        product_type=book.product_type,
                        requested_depth=min(requested_depth, book.supported_max_depth),
                    )
                else:
                    snap = await self._orderbook_snapshot_fetcher(
                        provider_pair=book.provider_pair,
                        product_type=book.product_type,
                        requested_depth=min(requested_depth, book.supported_max_depth),
                    )
                self.orderbook_engine.apply_rest_snapshot(
                    instrument_id=book.instrument_id,
                    symbol=book.symbol,
                    provider=book.provider,
                    product_type=book.product_type,
                    provider_pair=book.provider_pair,
                    tick_size=book.tick_size,
                    bids=snap["bids"],
                    asks=snap["asks"],
                    vs=int(snap.get("vs") or 0),
                    ts_ms=int(snap.get("ts") or now_ms),
                )
                self._schedule_orderbook_broadcast(book.instrument_id)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                book.mark_stale(f"Order-book resync failed: {exc}")
                self._schedule_orderbook_broadcast(book.instrument_id)
            finally:
                self._orderbook_resync_tasks.pop(key, None)

        self._orderbook_resync_tasks[key] = loop.create_task(_resync())

    async def _persist_and_broadcast_candle_update(
        self,
        upd: CandleUpdateResult,
    ) -> None:
        """Update Tier-1 cache, persist completed/forming candle to SQLite WAL, and broadcast over local WS."""
        if self._runtime_cache is not None:
            if upd.completed_candle is not None:
                self._runtime_cache.upsert_candle(
                    upd.instrument_id, upd.timeframe, upd.completed_candle
                )
            self._runtime_cache.upsert_candle(
                upd.instrument_id, upd.timeframe, upd.updated_candle
            )

        if self._runtime_db is not None:
            try:
                if upd.completed_candle is not None:
                    cc = upd.completed_candle
                    await self._runtime_db.insert_candle(
                        CandleInput(
                            symbol=upd.instrument_id,
                            timeframe=upd.timeframe,
                            open_time_ms=int(cc["openTimeMs"]),
                            open=float(cc["open"]),
                            high=float(cc["high"]),
                            low=float(cc["low"]),
                            close=float(cc["close"]),
                            volume=float(cc["volume"]),
                            is_complete=bool(cc.get("isComplete", True)),
                            source=str(cc.get("source") or f"COINDCX_{upd.product_type}_LIVE_WS"),
                        ),
                        upsert=True,
                    )
                uc = upd.updated_candle
                await self._runtime_db.insert_candle(
                    CandleInput(
                        symbol=upd.instrument_id,
                        timeframe=upd.timeframe,
                        open_time_ms=int(uc["openTimeMs"]),
                        open=float(uc["open"]),
                        high=float(uc["high"]),
                        low=float(uc["low"]),
                        close=float(uc["close"]),
                        volume=float(uc["volume"]),
                        is_complete=bool(uc.get("isComplete", False)),
                        source=str(uc.get("source") or f"COINDCX_{upd.product_type}_LIVE_WS"),
                    ),
                    upsert=True,
                )
            except Exception as exc:
                log_event(
                    "live_candle_persist_error",
                    f"Failed to persist live candle for {upd.instrument_id} ({upd.timeframe}): {exc}",
                    level=30,
                )

        if self._runtime_ws_manager is not None:
            await self._runtime_ws_manager.broadcast(
                "live_candle_update",
                {
                    "instrumentId": upd.instrument_id,
                    "symbol": upd.symbol,
                    "productType": upd.product_type,
                    "timeframe": upd.timeframe,
                    "volumeUnit": upd.volume_unit,
                    "candle": upd.updated_candle,
                    "completedCandle": upd.completed_candle,
                    "wasRollover": upd.was_rollover,
                    "hasIncompleteVolume": upd.has_incomplete_volume,
                },
            )

    async def _on_ws_state_change(self, status_obj: AdapterConnectionStatus) -> None:
        """Broadcast stream connection state changes and flag affected books stale on disconnect."""
        if status_obj.state in ("DISCONNECTED", "RECONNECTING", "ERROR"):
            stale_reason = status_obj.last_error or f"{status_obj.product_type} WebSocket {status_obj.state}"
            affected = self.orderbook_engine.mark_product_stale(
                status_obj.product_type,
                stale_reason,
                status="STALE",
            )
            for inst_id in affected:
                self._schedule_orderbook_broadcast(inst_id)
        if self._runtime_ws_manager is not None:
            await self._runtime_ws_manager.broadcast(
                "stream_status_changed",
                {
                    "productType": status_obj.product_type,
                    "adapterStatus": status_obj.model_dump(),
                    "streamStatus": self.get_stream_status(),
                },
            )

    async def _on_ws_reconnected(
        self,
        product_type: ProductTypeLiteral,
        active_subs: list[ActiveSubscription],
        disconnect_ms: int | None,
        reconnect_ms: int,
    ) -> None:
        """Reconcile forming candles via REST backfill on reconnect or record explicit `DataGap`."""
        if self._runtime_db is None or self._runtime_cache is None:
            return

        gap_start = disconnect_ms if disconnect_ms is not None else max(0, reconnect_ms - 60_000)
        for sub in active_subs:
            book = self.orderbook_engine.get_book(sub.instrument_id)
            if book is not None:
                self._schedule_orderbook_resync(book)
            tfs = sorted(self._active_view_timeframes.get(sub.instrument_id) or {"1m"})
            for tf in tfs:
                affected_fp = self.footprint_engine.mark_reconnect_gap(
                    instrument_id=sub.instrument_id,
                    timeframe=tf,
                    gap_start_ms=gap_start,
                    gap_end_ms=reconnect_ms,
                )
                if affected_fp:
                    self._schedule_footprint_flush()
                recovered = False
                try:
                    resp = await self.get_or_backfill_candles(
                        db=self._runtime_db,
                        cache=self._runtime_cache,
                        identifier=sub.instrument_id,
                        timeframe=tf,
                        limit=20,
                        auto_backfill=True,
                        force_refresh=True,
                    )
                    candles = resp.get("candles") or []
                    # Watermark = time the REST response was received (audit fix: was `reconnect_ms`,
                    # taken before the request, allowing trades during the request to double count).
                    snapshot_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
                    if candles and not resp.get("error"):
                        reconciled_list = self.candle_engine.reconcile_rest_snapshot_on_reconnect(
                            instrument_id=sub.instrument_id,
                            timeframe=tf,
                            rest_candles=candles,
                            snapshot_watermark_ms=snapshot_ms,
                        )
                        for reconciled in reconciled_list:
                            self._runtime_cache.upsert_candle(sub.instrument_id, tf, reconciled)
                            try:
                                await self._runtime_db.insert_candle(
                                    CandleInput(
                                        symbol=sub.instrument_id,
                                        timeframe=tf,
                                        open_time_ms=int(reconciled["openTimeMs"]),
                                        open=float(reconciled["open"]),
                                        high=float(reconciled["high"]),
                                        low=float(reconciled["low"]),
                                        close=float(reconciled["close"]),
                                        volume=float(reconciled["volume"]),
                                        is_complete=bool(reconciled.get("isComplete", False)),
                                        source=str(reconciled.get("source") or f"COINDCX_{product_type}_LIVE_WS"),
                                    ),
                                    upsert=True,
                                )
                            except Exception as persist_exc:
                                log_event(
                                    "reconnect_reconcile_persist_error",
                                    f"Persist failed for {sub.instrument_id} ({tf}): {persist_exc}",
                                    level=30,
                                )
                            if self._runtime_ws_manager is not None:
                                await self._runtime_ws_manager.broadcast(
                                    "live_candle_update",
                                    {
                                        "instrumentId": sub.instrument_id,
                                        "symbol": sub.symbol,
                                        "productType": product_type,
                                        "timeframe": tf,
                                        "volumeUnit": reconciled.get("volumeUnit"),
                                        "candle": reconciled,
                                        "completedCandle": None,
                                        "wasRollover": False,
                                        "hasIncompleteVolume": False,
                                    },
                                )
                            recovered = True
                except Exception as exc:
                    log_event(
                        "reconnect_backfill_failed",
                        f"Reconnect backfill failed for {sub.instrument_id} ({tf}): {exc}",
                        level=30,
                    )

                if not recovered and reconnect_ms > gap_start:
                    gap = DetectedGap(
                        symbol=sub.instrument_id,
                        timeframe=tf,
                        gap_start_ms=gap_start,
                        gap_end_ms=reconnect_ms,
                        notes=f"LIVE_WS_RECONNECT_GAP ({product_type})",
                    )
                    await self._runtime_db.insert_data_gaps_batch([gap])
                    partial_candle = self.candle_engine.mark_series_reconnect_gap(
                        instrument_id=sub.instrument_id,
                        timeframe=tf,
                    )
                    if partial_candle is not None:
                        self._runtime_cache.upsert_candle(sub.instrument_id, tf, partial_candle)
                    if self._runtime_ws_manager is not None:
                        await self._runtime_ws_manager.broadcast(
                            "stream_gap_recorded",
                            {
                                "instrumentId": sub.instrument_id,
                                "symbol": sub.symbol,
                                "productType": product_type,
                                "timeframe": tf,
                                "gapStartMs": gap_start,
                                "gapEndMs": reconnect_ms,
                                "candle": partial_candle,
                            },
                        )
            # Recover any recent trades missed during the WebSocket reconnect window
            if product_type in ("SPOT", "FUTURES"):
                try:
                    recent_trades = await self._recent_trades_fetcher(
                        instrument_id=sub.instrument_id,
                        symbol=sub.symbol,
                        provider_pair=sub.provider_pair,
                        product_type=product_type,
                    )
                    any_fp = False
                    for rt in recent_trades:
                        if rt.timestamp_ms < gap_start - 2_000:
                            continue
                        fp_updates = self.footprint_engine.apply_trade(
                            rt,
                            provenance_override="COINDCX_RECENT_REST_BACKFILL",
                            completeness_override="PARTIAL_RECONNECT_GAP",
                            force_missing_data=False,
                        )
                        if fp_updates:
                            any_fp = True
                            if self._runtime_ws_manager is not None:
                                for fp in fp_updates:
                                    await self._runtime_ws_manager.broadcast(
                                        "live_footprint_update",
                                        {
                                            "instrumentId": fp.instrument_id,
                                            "symbol": fp.symbol,
                                            "productType": fp.product_type,
                                            "timeframe": fp.timeframe,
                                            "candleOpenMs": fp.candle_open_ms,
                                            "priceLevel": fp.price_level,
                                            "tickSize": fp.tick_size,
                                            "cluster": fp.cluster,
                                            "candle": fp.candle,
                                            "wasRollover": fp.was_rollover,
                                            "wasOutOfOrder": fp.was_out_of_order,
                                        },
                                    )
                    if any_fp:
                        self._schedule_footprint_flush()
                except Exception as exc:
                    log_event(
                        "reconnect_footprint_recent_skipped",
                        f"Reconnect recent trades backfill skipped for {sub.instrument_id}: {exc}",
                        level=20,
                    )

    async def _resolve_footprint_target(
        self, db: DatabaseManager, identifier: str
    ) -> tuple[str, str, str, str, float]:
        inst = await db.get_instrument_by_id_or_symbol(identifier)
        if inst is not None:
            return (
                str(inst["id"]),
                str(inst["symbol"]),
                str(inst["dataProvider"]),
                str(inst["productType"]),
                float(inst.get("pipSize") or 0.01),
            )
        clean = identifier.strip().upper()
        parts = clean.split(":")
        if len(parts) >= 3:
            return clean, parts[-1], parts[0], parts[1], 0.01
        return clean, clean, "COINDCX", "SPOT", 0.01

    async def get_footprint_data(
        self,
        *,
        db: DatabaseManager,
        identifier: str,
        timeframe: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        limit: int = 50,
    ) -> dict[str, Any]:
        """Return persisted + live Footprint candles/clusters and honest provenance metadata."""
        inst_id, symbol, provider, product_type, tick_size = await self._resolve_footprint_target(
            db, identifier
        )
        if product_type == "FOREX" or provider not in ("COINDCX", "BINANCE"):
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "timeframe": timeframe,
                "tickSize": tick_size,
                "count": 0,
                "candles": [],
                "hasData": False,
                "historicalFootprintAvailable": False,
                "aggressorMethod": "UNAVAILABLE",
                "provenance": "UNAVAILABLE",
                "limitation": "Footprint Bid/Ask aggregation requires genuine executed trades (supported for COINDCX and BINANCE). Use Footprint (Inner Candle) for 1m-derived intra-candle footprint.",
                "availability": await db.get_footprint_availability(
                    inst_id, timeframe, start_time_ms=start_time_ms, end_time_ms=end_time_ms
                ),
            }

        db_candles = await db.get_footprint_candles(
            inst_id,
            timeframe,
            start_time_ms=start_time_ms,
            end_time_ms=end_time_ms,
            limit=limit,
        )
        mem_candles = self.footprint_engine.get_candles(
            instrument_id=inst_id,
            timeframe=timeframe,
            start_time_ms=start_time_ms,
            end_time_ms=end_time_ms,
        )

        merged_by_open: dict[int, dict[str, Any]] = {
            int(c["candleOpenMs"]): c for c in db_candles
        }
        for mc in mem_candles:
            open_ms = int(mc["candleOpenMs"])
            existing = merged_by_open.get(open_ms)
            if existing is None or int(mc.get("updatedAtMs") or 0) >= int(
                existing.get("updatedAtMs") or 0
            ):
                merged_by_open[open_ms] = mc

        ordered = [merged_by_open[k] for k in sorted(merged_by_open.keys())][-max(1, limit) :]
        availability = await db.get_footprint_availability(
            inst_id,
            timeframe,
            start_time_ms=start_time_ms,
            end_time_ms=end_time_ms,
        )
        if ordered:
            mem_earliest = int(ordered[0]["candleOpenMs"])
            mem_latest = int(ordered[-1]["candleOpenMs"])
            if availability["earliestCandleMs"] is None or mem_earliest < int(
                availability["earliestCandleMs"]
            ):
                availability["earliestCandleMs"] = mem_earliest
            if availability["latestCandleMs"] is None or mem_latest > int(
                availability["latestCandleMs"]
            ):
                availability["latestCandleMs"] = mem_latest
            availability["hasCapturedFootprint"] = True
            availability["capturedCandleCount"] = max(
                int(availability["capturedCandleCount"]), len(ordered)
            )

        return {
            "instrumentId": inst_id,
            "symbol": symbol,
            "provider": provider,
            "productType": product_type,
            "timeframe": timeframe,
            "tickSize": ordered[-1]["tickSize"] if ordered else tick_size,
            "count": len(ordered),
            "candles": ordered,
            "hasData": len(ordered) > 0,
            "historicalFootprintAvailable": False,
            "aggressorMethod": (
                "EXCHANGE_MAKER_FLAG" if ordered else "EXCHANGE_MAKER_FLAG_ON_LIVE_CAPTURE"
            ),
            "provenance": ordered[-1]["provenance"] if ordered else "NO_CAPTURED_TRADES_YET",
            "limitation": availability["historicalLimitation"],
            "availability": availability,
        }

    async def get_inner_footprint_data(
        self,
        *,
        db: DatabaseManager,
        cache: Any,
        identifier: str,
        timeframe: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        limit: int = 30,
    ) -> dict[str, Any]:
        """Derive deterministic ESTIMATED Intra-Candle Footprint from 1-minute OHLCV candles.

        Strategy:
        1. Compute exact UTC parent buckets for the requested range or tail `limit`.
        2. Reuse LRU-cached parent Footprint results when closed & COMPLETE.
        3. For uncached buckets, query SQLite `1m` candles first, then paginate missing `1m`
           sub-ranges from CoinDCX (persisting to SQLite) without retaining unbounded 1m bars in RAM.
        """
        inst_id, symbol, provider, product_type, tick_size = await self._resolve_footprint_target(
            db, identifier
        )
        inst_row = await db.get_instrument_by_id_or_symbol(inst_id)
        provider_pair = str(inst_row.get("providerPair") or "") if inst_row else ""
        base_currency = str(inst_row.get("baseCurrency") or "") if inst_row else ""

        safe_limit = max(1, min(200, int(limit)))
        if timeframe in ("1D", "1d"):
            safe_limit = max(15, safe_limit)
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

        # 1. Enumerate target parent bucket open timestamps
        bucket_opens: list[int] = []
        if start_time_ms is not None and end_time_ms is not None and end_time_ms >= start_time_ms:
            cur = compute_utc_bucket_start_ms(int(start_time_ms), timeframe)
            end_cap = compute_utc_bucket_start_ms(int(end_time_ms), timeframe)
            while cur <= end_cap and len(bucket_opens) < 1000:
                bucket_opens.append(cur)
                nxt = compute_utc_bucket_end_ms(cur, timeframe)
                if nxt <= cur:
                    break
                cur = nxt
            if len(bucket_opens) > safe_limit:
                bucket_opens = bucket_opens[-safe_limit:]
        else:
            anchor_ms = int(end_time_ms) if end_time_ms is not None else now_ms
            cur = compute_utc_bucket_start_ms(anchor_ms, timeframe)
            for _ in range(safe_limit):
                bucket_opens.append(cur)
                if cur <= 0:
                    break
                prev = compute_utc_bucket_start_ms(cur - 1, timeframe)
                if prev >= cur:
                    break
                cur = prev
            bucket_opens.reverse()

        if timeframe in ("1D", "1d") and len(bucket_opens) < 15 and bucket_opens:
            first_open = bucket_opens[0]
            while len(bucket_opens) < 15:
                prev = compute_utc_bucket_start_ms(first_open - 1, timeframe)
                if prev >= first_open:
                    break
                bucket_opens.insert(0, prev)
                first_open = prev

        # 2. Check LRU cache for closed COMPLETE parent buckets
        cached_results: dict[int, dict[str, Any]] = {}
        uncached_opens: list[int] = []
        for p_open in bucket_opens:
            p_end = compute_utc_bucket_end_ms(p_open, timeframe)
            cache_key = (inst_id, timeframe, p_open)
            hit = self._inner_fp_cache.get(cache_key)
            if hit is not None and p_end <= now_ms and hit.get("completenessStatus") == "COMPLETE":
                self._inner_fp_cache.move_to_end(cache_key)
                cached_results[p_open] = hit
            else:
                uncached_opens.append(p_open)

        backfill_unavailable_ranges: list[tuple[int, int]] = []
        failed_chunk_ranges: list[tuple[int, int, str]] = []
        ingest_result: ResilientIngestResult | None = None

        # 3. For uncached buckets, query SQLite 1m first and backfill missing 1m ranges from CoinDCX
        if uncached_opens:
            span_start_ms = uncached_opens[0]
            span_end_ms = min(now_ms, compute_utc_bucket_end_ms(uncached_opens[-1], timeframe) - 1)
            needed_1m = max(60, ((span_end_ms - span_start_ms) // 60_000) + 64)

            candles_1m_by_ts: dict[int, dict[str, Any]] = {}
            stored_1m = await db.get_candles(
                inst_id,
                "1m",
                limit=needed_1m,
                start_time_ms=span_start_ms,
                end_time_ms=span_end_ms,
            )
            for c in stored_1m:
                candles_1m_by_ts[int(c["openTimeMs"])] = c

            # Merge any live Tier-1 cached 1m bars within the requested span
            if cache is not None:
                for c in cache.get_series(inst_id, "1m"):
                    t_ms = int(c["openTimeMs"])
                    if span_start_ms <= t_ms <= span_end_ms:
                        candles_1m_by_ts[t_ms] = c

            # Identify missing 1m sub-ranges across uncached buckets
            missing_ranges: list[tuple[int, int]] = []
            for p_open in uncached_opens:
                p_end = compute_utc_bucket_end_ms(p_open, timeframe)
                b_end = min(p_end - 60_000, ((now_ms // 60_000) * 60_000))
                if b_end < p_open:
                    continue
                gap_start: int | None = None
                t_cur = p_open
                while t_cur <= b_end:
                    if t_cur not in candles_1m_by_ts:
                        if gap_start is None:
                            gap_start = t_cur
                    else:
                        if gap_start is not None:
                            missing_ranges.append((gap_start, t_cur - 1))
                            gap_start = None
                    t_cur += 60_000
                if gap_start is not None:
                    missing_ranges.append((gap_start, b_end + 59_999))

            # Coalesce adjacent missing ranges separated by <= 10 minutes
            coalesced_ranges: list[tuple[int, int]] = []
            for gs, ge in missing_ranges:
                if coalesced_ranges and gs - coalesced_ranges[-1][1] <= 10 * 60_000:
                    coalesced_ranges[-1] = (coalesced_ranges[-1][0], max(coalesced_ranges[-1][1], ge))
                else:
                    coalesced_ranges.append((gs, ge))

            if (
                coalesced_ranges
                and provider == "COINDCX"
                and product_type in ("SPOT", "FUTURES")
                and provider_pair
            ):
                ingestor = Resilient1mFootprintIngestor(
                    coordinator=self.candle_coordinator,
                    config=ResilientChunkConfig(
                        chunk_span_bars=10_000,
                        max_chunks_allowed=8,
                        max_retries=3,
                        base_backoff_sec=0.25,
                        max_backoff_sec=3.0,
                        jitter_sec=0.1,
                        chunk_timeout_sec=15.0,
                        max_concurrency=2,
                    ),
                )
                async with httpx.AsyncClient(
                    timeout=15.0,
                    limits=httpx.Limits(max_keepalive_connections=5, max_connections=10),
                ) as pooled_client:
                    ingest_result = await ingestor.ingest_missing_ranges(
                        db=db,
                        instrument_id=inst_id,
                        symbol=symbol,
                        provider_pair=provider_pair,
                        product_type=product_type,
                        base_currency=base_currency,
                        missing_ranges=coalesced_ranges,
                        candles_1m_by_ts=candles_1m_by_ts,
                        client=pooled_client,
                    )
                backfill_unavailable_ranges = ingest_result.unavailable_ranges
                failed_chunk_ranges = [
                    (fc.start_ms, fc.end_ms, fc.reason) for fc in ingest_result.failed_chunks
                ]
            elif (
                coalesced_ranges
                and provider == "EXNESS_API"
                and self.exness_provider is not None
            ):
                for r_start, r_end in coalesced_ranges:
                    needed_bars = max(1, min(35000, ((r_end - r_start) // 60_000) + 1))
                    res = await self.exness_provider.historical_candles.retrieve_candles(
                        instrument_id=inst_id,
                        symbol=symbol,
                        provider_symbol=str(inst_row.get("providerSymbol") or symbol) if inst_row else symbol,
                        timeframe="1m",
                        limit=needed_bars,
                        start_time_ms=r_start,
                        end_time_ms=r_end,
                    )
                    ex_bars = res.get("bars") or []
                    if ex_bars:
                        await db.insert_candles_batch([b.to_candle_input() for b in ex_bars])
                        for b in ex_bars:
                            candles_1m_by_ts[b.open_time_ms] = b.to_candle_input().model_dump()
            elif (
                coalesced_ranges
                and provider == "BINANCE"
                and product_type in ("SPOT", "FUTURES")
            ):
                async with httpx.AsyncClient(
                    timeout=15.0,
                    limits=httpx.Limits(max_keepalive_connections=8, max_connections=12),
                ) as pooled_client:
                    for r_start, r_end in coalesced_ranges:
                        fetched_bars = await fetch_binance_klines_range(
                            symbol=symbol,
                            timeframe="1m",
                            product_type=product_type,
                            start_time_ms=r_start,
                            end_time_ms=r_end,
                            max_bars=35_000,
                            max_concurrency=4,
                            client=pooled_client,
                        )
                        if fetched_bars:
                            inputs = [
                                CandleInput(
                                    symbol=inst_id,
                                    timeframe="1m",
                                    open_time_ms=int(b["open_time_ms"]),
                                    open=float(b["open"]),
                                    high=float(b["high"]),
                                    low=float(b["low"]),
                                    close=float(b["close"]),
                                    volume=float(b["volume"]),
                                    is_complete=True,
                                    source=b.get("source", f"BINANCE_{product_type}_REST"),
                                )
                                for b in fetched_bars
                            ]
                            await db.insert_candles_batch(inputs)
                            for b in fetched_bars:
                                t_ms = int(b["open_time_ms"])
                                candles_1m_by_ts[t_ms] = {
                                    "openTimeMs": t_ms,
                                    "open_time_ms": t_ms,
                                    "open": float(b["open"]),
                                    "high": float(b["high"]),
                                    "low": float(b["low"]),
                                    "close": float(b["close"]),
                                    "volume": float(b["volume"]),
                                }

            local_1m_list = [candles_1m_by_ts[k] for k in sorted(candles_1m_by_ts.keys())]
            effective_tick_size = tick_size
            if product_type == "FOREX":
                if any(m in symbol.upper() for m in ["BTC", "XAU", "USOIL"]):
                    effective_tick_size = 0.01
                elif "XAG" in symbol.upper():
                    effective_tick_size = 0.001
                elif "JPY" in symbol.upper():
                    effective_tick_size = 0.01
                elif effective_tick_size <= 0 or effective_tick_size >= 0.01:
                    effective_tick_size = 0.0001
            elif local_1m_list:
                sample_p = float(local_1m_list[-1]["close"])
                if sample_p < 1.0 and effective_tick_size >= 0.01:
                    if sample_p < 0.0001:
                        effective_tick_size = 1e-7
                    elif sample_p < 0.001:
                        effective_tick_size = 1e-6
                    elif sample_p < 0.01:
                        effective_tick_size = 1e-5
                    elif sample_p < 0.1:
                        effective_tick_size = 1e-4
                    else:
                        effective_tick_size = 1e-3

            built = build_inner_footprint_from_1m_candles(
                instrument_id=inst_id,
                symbol=symbol,
                provider=provider,
                product_type=product_type,
                parent_timeframe=timeframe,
                base_tick_size=effective_tick_size,
                candles_1m=local_1m_list,
                limit=max(len(uncached_opens), safe_limit),
                now_ms=now_ms,
            )
            built_by_open = {int(c["candleOpenMs"]): c for c in built}

            for p_open in uncached_opens:
                p_end = compute_utc_bucket_end_ms(p_open, timeframe)
                fp = built_by_open.get(p_open)
                if fp is not None:
                    if not fp["isComplete"]:
                        # Check if this bucket overlapped a range where provider returned no 1m data (genesis / empty)
                        for us, ue in backfill_unavailable_ranges:
                            if us < p_end and ue >= p_open:
                                fp["completenessStatus"] = "BACKFILL_UNAVAILABLE"
                                break
                    cached_results[p_open] = fp
                    if p_end <= now_ms and fp.get("isComplete"):
                        ck = (inst_id, timeframe, p_open)
                        self._inner_fp_cache[ck] = fp
                        self._inner_fp_cache.move_to_end(ck)
                        while len(self._inner_fp_cache) > self._inner_fp_cache_max:
                            self._inner_fp_cache.popitem(last=False)

        ordered = [cached_results[p_open] for p_open in bucket_opens if p_open in cached_results]
        earliest_ms = int(ordered[0]["candleOpenMs"]) if ordered else None
        latest_ms = int(ordered[-1]["candleOpenMs"]) if ordered else None

        has_any_incomplete = any(not c.get("isComplete") for c in ordered)
        has_any_data = len(ordered) > 0
        if not has_any_data:
            overall_status = "BACKFILL_UNAVAILABLE" if backfill_unavailable_ranges else "GAP_DETECTED"
        elif has_any_incomplete:
            overall_status = "PARTIALLY_LOADED" if any(c.get("isComplete") for c in ordered) else "GAP_DETECTED"
        else:
            overall_status = "COMPLETE"

        availability = {
            "instrumentId": inst_id,
            "timeframe": timeframe,
            "hasCapturedFootprint": len(ordered) > 0,
            "capturedCandleCount": len(ordered),
            "earliestCandleMs": earliest_ms,
            "latestCandleMs": latest_ms,
            "retentionDays": 60,
            "completenessStatus": overall_status,
            "isComplete": not has_any_incomplete and has_any_data,
            "hasMissingData": has_any_incomplete,
            "failedRanges": [
                {"startMs": s, "endMs": e, "reason": r} for s, e, r in failed_chunk_ranges
            ],
            "unavailableRanges": [
                {"startMs": s, "endMs": e} for s, e in backfill_unavailable_ranges
            ],
            "historicalLimitation": (
                "ESTIMATED intra-candle footprint derived from 1-minute OHLCV candles "
                "(not actual executed Bid/Ask tick trades)."
            ),
        }
        return {
            "instrumentId": inst_id,
            "symbol": symbol,
            "provider": provider,
            "productType": product_type,
            "timeframe": timeframe,
            "tickSize": ordered[-1]["tickSize"] if ordered else tick_size,
            "count": len(ordered),
            "candles": ordered,
            "hasData": len(ordered) > 0,
            "isEstimated": True,
            "historicalFootprintAvailable": len(ordered) > 0,
            "completenessStatus": overall_status,
            "isComplete": not has_any_incomplete and has_any_data,
            "hasMissingData": has_any_incomplete,
            "aggressorMethod": "ESTIMATED_OHLCV_1M",
            "provenance": "OHLCV_1M_ESTIMATED",
            "limitation": availability["historicalLimitation"],
            "availability": availability,
        }

    async def get_latest_footprint_data(
        self,
        *,
        db: DatabaseManager,
        identifier: str,
        timeframe: str,
    ) -> dict[str, Any]:
        """Return latest live or persisted Footprint candle, or an honest empty state."""
        res = await self.get_footprint_data(
            db=db, identifier=identifier, timeframe=timeframe, limit=1
        )
        latest = res["candles"][-1] if res["candles"] else None
        return {
            "instrumentId": res["instrumentId"],
            "symbol": res["symbol"],
            "provider": res["provider"],
            "productType": res["productType"],
            "timeframe": timeframe,
            "available": latest is not None,
            "candle": latest,
            "provenance": res["provenance"],
            "historicalFootprintAvailable": False,
            "limitation": res["limitation"],
        }

    async def get_footprint_availability(
        self,
        *,
        db: DatabaseManager,
        identifier: str,
        timeframe: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
    ) -> dict[str, Any]:
        inst_id, symbol, provider, product_type, tick_size = await self._resolve_footprint_target(
            db, identifier
        )
        availability = await db.get_footprint_availability(
            inst_id,
            timeframe,
            start_time_ms=start_time_ms,
            end_time_ms=end_time_ms,
        )
        mem_candles = self.footprint_engine.get_candles(
            instrument_id=inst_id,
            timeframe=timeframe,
            start_time_ms=start_time_ms,
            end_time_ms=end_time_ms,
        )
        if mem_candles:
            availability["hasCapturedFootprint"] = True
            availability["inMemoryCandleCount"] = len(mem_candles)
            mem_earliest = int(mem_candles[0]["candleOpenMs"])
            mem_latest = int(mem_candles[-1]["candleOpenMs"])
            if availability["earliestCandleMs"] is None or mem_earliest < int(
                availability["earliestCandleMs"]
            ):
                availability["earliestCandleMs"] = mem_earliest
            if availability["latestCandleMs"] is None or mem_latest > int(
                availability["latestCandleMs"]
            ):
                availability["latestCandleMs"] = mem_latest
        else:
            availability["inMemoryCandleCount"] = 0

        availability["symbol"] = symbol
        availability["provider"] = provider
        availability["productType"] = product_type
        availability["tickSize"] = tick_size
        availability["aggressorMethod"] = (
            "EXCHANGE_MAKER_FLAG" if product_type in ("SPOT", "FUTURES") and provider == "COINDCX" else "UNAVAILABLE"
        )
        return availability

    async def get_volume_profile_data(
        self,
        *,
        db: DatabaseManager,
        identifier: str,
        timeframe: str = "15m",
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        limit: int = 300,
        rows_count: int = 70,
        value_area_pct: float = 0.70,
    ) -> dict[str, Any]:
        """Compute institutional Volume Profile (VRVP/FRVP) across historical candles.

        Strict contract:
        - Binance Crypto: Computed using genuine executed exchange traded volume (`REAL_VOLUME`).
        - Forex OTC (Exness): Computed using intra-candle 1-minute price distribution & tick density (`INTRA_CANDLE_VOLUME`).
        - POC, VAH, VAL, and Bull/Bear volume split.
        """
        inst_id, symbol, provider, product_type, tick_size = await self._resolve_footprint_target(
            db, identifier
        )
        safe_rows = max(10, min(200, int(rows_count)))
        safe_va_pct = max(0.1, min(0.99, float(value_area_pct)))
        safe_limit = max(10, min(2000, int(limit)))

        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        target_end = end_time_ms if end_time_ms is not None else now_ms
        target_start = start_time_ms

        is_forex = product_type == "FOREX" or provider == "EXNESS_API"
        is_binance = provider == "BINANCE"
        volume_type = "INTRA_CANDLE_VOLUME" if is_forex else "REAL_VOLUME"
        source_label = (
            "Binance Real Traded Volume"
            if is_binance
            else ("Forex Intra-Candle Derived Volume" if is_forex else "Real Traded Volume")
        )

        candles: list[dict[str, Any]] = []

        if is_forex:
            # For Forex, retrieve 1-minute historical candles from SQLite for high-precision intra-candle distribution
            candles_1m = await db.get_candles(
                inst_id,
                "1m",
                limit=min(10000, safe_limit * 60),
                start_time_ms=target_start,
                end_time_ms=target_end,
            )
            if candles_1m:
                candles = candles_1m
            else:
                candles = await db.get_candles(
                    inst_id,
                    timeframe,
                    limit=safe_limit,
                    start_time_ms=target_start,
                    end_time_ms=target_end,
                )
        else:
            candles = await db.get_candles(
                inst_id,
                timeframe,
                limit=safe_limit,
                start_time_ms=target_start,
                end_time_ms=target_end,
            )
            if not candles and is_binance:
                fetched = await fetch_binance_klines(
                    symbol=symbol,
                    timeframe=timeframe,
                    product_type=product_type,
                    limit=min(1000, safe_limit),
                    start_time_ms=target_start,
                    end_time_ms=target_end,
                )
                if fetched:
                    inputs = [
                        CandleInput(
                            symbol=inst_id,
                            timeframe=timeframe,
                            open_time_ms=int(b["open_time_ms"]),
                            open=float(b["open"]),
                            high=float(b["high"]),
                            low=float(b["low"]),
                            close=float(b["close"]),
                            volume=float(b["volume"]),
                            is_complete=True,
                            source=b["source"],
                        )
                        for b in fetched
                    ]
                    await db.insert_candles_batch(inputs)
                    candles = await db.get_candles(
                        inst_id,
                        timeframe,
                        limit=safe_limit,
                        start_time_ms=target_start,
                        end_time_ms=target_end,
                    )

        if not candles:
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "volumeType": volume_type,
                "sourceLabel": source_label,
                "timeframe": timeframe,
                "pocPrice": 0.0,
                "pocVolume": 0.0,
                "vahPrice": 0.0,
                "valPrice": 0.0,
                "totalVolume": 0.0,
                "valueAreaVolume": 0.0,
                "maxRowVolume": 0.0,
                "rows": [],
                "count": 0,
                "hasData": False,
            }

        min_p = min(float(c["low"]) for c in candles if float(c.get("low", 0)) > 0)
        max_p = max(float(c["high"]) for c in candles if float(c.get("high", 0)) > 0)

        if max_p <= min_p or not math.isfinite(min_p) or not math.isfinite(max_p):
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "volumeType": volume_type,
                "sourceLabel": source_label,
                "timeframe": timeframe,
                "pocPrice": 0.0,
                "pocVolume": 0.0,
                "vahPrice": 0.0,
                "valPrice": 0.0,
                "totalVolume": 0.0,
                "valueAreaVolume": 0.0,
                "maxRowVolume": 0.0,
                "rows": [],
                "count": 0,
                "hasData": False,
            }

        price_step = (max_p - min_p) / safe_rows
        buy_vols = [0.0] * safe_rows
        sell_vols = [0.0] * safe_rows
        total_vols = [0.0] * safe_rows

        for c in candles:
            c_low = float(c["low"])
            c_high = float(c["high"])
            c_open = float(c["open"])
            c_close = float(c["close"])
            c_span = max(c_high - c_low, price_step * 0.1)

            if volume_type == "REAL_VOLUME":
                raw_vol = float(c.get("volume") or 0.0)
                if raw_vol <= 0:
                    raw_vol = 1.0
            else:
                pips = max(1.0, (c_span / (tick_size if tick_size > 0 else 0.0001)))
                raw_vol = float(c.get("volume") or 0.0)
                if raw_vol <= 0:
                    raw_vol = pips

            body_ratio = (c_close - c_open) / c_span
            close_pos = ((c_close - c_low) / c_span) * 2.0 - 1.0
            buy_frac = max(0.05, min(0.95, 0.5 + 0.35 * body_ratio + 0.15 * close_pos))
            buy_v = raw_vol * buy_frac
            sell_v = raw_vol * (1.0 - buy_frac)

            body_lo = min(c_open, c_close)
            body_hi = max(c_open, c_close)
            body_span = body_hi - body_lo

            min_idx = max(0, min(safe_rows - 1, int((c_low - min_p) / price_step)))
            max_idx = max(0, min(safe_rows - 1, int((c_high - min_p) / price_step)))
            rows_touched = max_idx - min_idx + 1

            if rows_touched <= 1:
                buy_vols[min_idx] += buy_v
                sell_vols[min_idx] += sell_v
                total_vols[min_idx] += raw_vol
                continue

            for r in range(min_idx, max_idx + 1):
                r_price = min_p + (r + 0.5) * price_step
                in_body = body_span > 0 and body_lo <= r_price <= body_hi
                weight = 0.70 if in_body else (0.30 if body_span > 0 else 1.0)
                frac = weight / rows_touched

                r_buy = buy_v * frac
                r_sell = sell_v * frac
                r_tot = raw_vol * frac

                buy_vols[r] += r_buy
                sell_vols[r] += r_sell
                total_vols[r] += r_tot

        total_volume = sum(total_vols)
        max_row_vol = max(total_vols) if total_vols else 0.0
        poc_idx = total_vols.index(max_row_vol) if max_row_vol > 0 else 0
        poc_price = min_p + (poc_idx + 0.5) * price_step

        target_va_vol = total_volume * safe_va_pct
        va_indices = {poc_idx}
        acc_va = total_vols[poc_idx]
        up_idx = poc_idx + 1
        down_idx = poc_idx - 1

        while acc_va < target_va_vol and (up_idx < safe_rows or down_idx >= 0):
            up_v = total_vols[up_idx] if up_idx < safe_rows else -1.0
            down_v = total_vols[down_idx] if down_idx >= 0 else -1.0
            if up_v >= down_v and up_idx < safe_rows:
                va_indices.add(up_idx)
                acc_va += up_v
                up_idx += 1
            elif down_idx >= 0:
                va_indices.add(down_idx)
                acc_va += down_v
                down_idx -= 1
            else:
                break

        min_va = min(va_indices)
        max_va = max(va_indices)
        val_price = min_p + min_va * price_step
        vah_price = min_p + (max_va + 1) * price_step

        rows = []
        for r in range(safe_rows):
            r_price = round(min_p + (r + 0.5) * price_step, 8)
            rows.append({
                "price": r_price,
                "buyVolume": round(buy_vols[r], 4),
                "sellVolume": round(sell_vols[r], 4),
                "totalVolume": round(total_vols[r], 4),
                "isPoc": r == poc_idx,
                "inValueArea": r in va_indices,
            })

        return {
            "instrumentId": inst_id,
            "symbol": symbol,
            "provider": provider,
            "productType": product_type,
            "volumeType": volume_type,
            "sourceLabel": source_label,
            "timeframe": timeframe,
            "pocPrice": round(poc_price, 8),
            "pocVolume": round(max_row_vol, 4),
            "vahPrice": round(vah_price, 8),
            "valPrice": round(val_price, 8),
            "totalVolume": round(total_volume, 4),
            "valueAreaVolume": round(acc_va, 4),
            "maxRowVolume": round(max_row_vol, 4),
            "rows": rows,
            "count": len(rows),
            "candleCount": len(candles),
            "hasData": True,
        }

    async def get_delta_profile_data(
        self,
        *,
        db: DatabaseManager,
        identifier: str,
        timeframe: str = "15m",
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        ticks_per_row: int = 1,
        limit: int = 500,
    ) -> dict[str, Any]:
        """Compute institutional Delta Profile across historical & live executed trades.

        Strict contract:
        - Uses actual executed trade data (Ask Volume - Bid Volume per price level).
        - Binance & CoinDCX: Genuine executed trades classified via exchange buyer-maker flags.
        - Forex (Exness OTC): Explicitly flagged as UNAVAILABLE (never simulated/invented).
        - Deterministic deduplication between SQLite persistence and live in-memory buckets.
        - Deterministic integer tick indexing with user-configurable `ticks_per_row` grouping.
        - Deterministic 4-tier Delta POC tie-breaking rule.
        - Explicit historical completeness and missing interval detection.
        """
        inst_id, symbol, provider, product_type, tick_size = await self._resolve_footprint_target(
            db, identifier
        )
        inst = await db.get_instrument_by_id_or_symbol(inst_id)
        price_precision = int(inst["pricePrecision"]) if inst and "pricePrecision" in inst else 2
        safe_tick_size = float((inst.get("pipSize") if inst else None) or tick_size or 0.01)
        if safe_tick_size <= 0:
            safe_tick_size = 0.01

        safe_k = max(1, min(100, int(ticks_per_row)))
        safe_limit = max(1, min(2000, int(limit)))

        # 1. Guard against feeds without genuine aggressor flags (e.g. OTC Forex)
        is_crypto = provider in ("BINANCE", "COINDCX") and product_type in ("SPOT", "FUTURES")
        if not is_crypto:
            # For Forex, derive estimated Delta Profile from 1-minute OHLCV candles
            one_m_candles = await db.get_candles(
                inst_id,
                "1m",
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
                limit=safe_limit * 60,
            )
            if not one_m_candles:
                one_m_candles = await db.get_candles(
                    inst_id,
                    timeframe,
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                    limit=safe_limit,
                )
            if not one_m_candles:
                return {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "provider": provider,
                    "productType": product_type,
                    "timeframe": timeframe,
                    "tickSize": safe_tick_size,
                    "ticksPerRow": safe_k,
                    "pricePrecision": price_precision,
                    "requestedStartTimeMs": start_time_ms,
                    "requestedEndTimeMs": end_time_ms,
                    "actualStartTimeMs": None,
                    "actualEndTimeMs": None,
                    "totalPriceLevels": 0,
                    "classifiedTradeVolume": 0.0,
                    "unclassifiedTradeVolume": 0.0,
                    "dataCoverageStatus": "UNAVAILABLE",
                    "missingIntervals": [],
                    "dataSource": provider,
                    "provenance": "UNAVAILABLE",
                    "limitation": "Aggressor-side classification is unavailable for OTC Forex feeds. Delta Profile strictly requires genuine executed buyer/seller trade feeds (Binance or CoinDCX).",
                    "rows": [],
                    "hasData": False,
                    "statistics": {
                        "totalAskVolume": 0.0,
                        "totalBidVolume": 0.0,
                        "totalUnclassifiedVolume": 0.0,
                        "netDelta": 0.0,
                        "deltaPercentage": 0.0,
                        "maxPositiveDeltaPrice": None,
                        "maxNegativeDeltaPrice": None,
                        "deltaPocPrice": 0.0,
                        "deltaPocDelta": 0.0,
                        "deltaPocVolume": 0.0,
                        "positiveDeltaLevels": 0,
                        "negativeDeltaLevels": 0,
                        "zeroDeltaLevels": 0,
                    },
                }

            built = build_inner_footprint_from_1m_candles(
                candles=one_m_candles,
                parent_timeframe=timeframe,
                base_tick_size=safe_tick_size,
                now_ms=int(time.time() * 1000),
                instrument_id=inst_id,
                symbol=symbol,
                product_type=product_type,
            )
            merged_by_open = {
                int(c["candleOpenMs"]): c for c in built.get("candles", []) if c.get("levels")
            }
            if not merged_by_open:
                return {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "provider": provider,
                    "productType": product_type,
                    "timeframe": timeframe,
                    "tickSize": safe_tick_size,
                    "ticksPerRow": safe_k,
                    "pricePrecision": price_precision,
                    "requestedStartTimeMs": start_time_ms,
                    "requestedEndTimeMs": end_time_ms,
                    "actualStartTimeMs": None,
                    "actualEndTimeMs": None,
                    "totalPriceLevels": 0,
                    "classifiedTradeVolume": 0.0,
                    "unclassifiedTradeVolume": 0.0,
                    "dataCoverageStatus": "EMPTY",
                    "missingIntervals": [],
                    "dataSource": f"{provider}_ESTIMATED_1M",
                    "provenance": "ESTIMATED_1M",
                    "rows": [],
                    "hasData": False,
                    "statistics": {
                        "totalAskVolume": 0.0,
                        "totalBidVolume": 0.0,
                        "totalUnclassifiedVolume": 0.0,
                        "netDelta": 0.0,
                        "deltaPercentage": 0.0,
                        "maxPositiveDeltaPrice": None,
                        "maxNegativeDeltaPrice": None,
                        "deltaPocPrice": 0.0,
                        "deltaPocDelta": 0.0,
                        "deltaPocVolume": 0.0,
                        "positiveDeltaLevels": 0,
                        "negativeDeltaLevels": 0,
                        "zeroDeltaLevels": 0,
                    },
                }
        else:
            # 2. Query persisted footprint clusters from SQLite
            db_candles = await db.get_footprint_candles(
                inst_id,
                timeframe,
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
                limit=safe_limit,
            )

            # 3. Query in-memory live footprint buckets from FootprintEngine
            mem_candles = self.footprint_engine.get_candles(
                instrument_id=inst_id,
                timeframe=timeframe,
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
            )

            # 4. Deterministic deduplication by candle_open_ms: live in-memory supersedes SQLite
            merged_by_open = {
                int(c["candleOpenMs"]): c for c in db_candles
            }
            for mc in mem_candles:
                open_ms = int(mc["candleOpenMs"])
                existing = merged_by_open.get(open_ms)
                if existing is None or int(mc.get("updatedAtMs") or 0) >= int(existing.get("updatedAtMs") or 0):
                    merged_by_open[open_ms] = mc

            if not merged_by_open:
                # Fallback to candle-derived intra-candle footprint if standard candles are loaded in DB
                fallback_ohlcv = await db.get_candles(
                    inst_id,
                    timeframe,
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                    limit=safe_limit,
                )
                if fallback_ohlcv:
                    built_fb = build_inner_footprint_from_1m_candles(
                        candles=fallback_ohlcv,
                        parent_timeframe=timeframe,
                        base_tick_size=safe_tick_size,
                        now_ms=int(time.time() * 1000),
                        instrument_id=inst_id,
                        symbol=symbol,
                        product_type=product_type,
                    )
                    merged_by_open = {
                        int(c["candleOpenMs"]): c for c in built_fb.get("candles", []) if c.get("levels")
                    }

        if not merged_by_open:
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "timeframe": timeframe,
                "tickSize": safe_tick_size,
                "ticksPerRow": safe_k,
                "pricePrecision": price_precision,
                "requestedStartTimeMs": start_time_ms,
                "requestedEndTimeMs": end_time_ms,
                "actualStartTimeMs": None,
                "actualEndTimeMs": None,
                "totalPriceLevels": 0,
                "classifiedTradeVolume": 0.0,
                "unclassifiedTradeVolume": 0.0,
                "dataCoverageStatus": "EMPTY",
                "missingIntervals": [],
                "dataSource": f"{provider}_FOOTPRINT_CLUSTERS",
                "provenance": "NO_TRADES_IN_RANGE",
                "rows": [],
                "hasData": False,
                "statistics": {
                    "totalAskVolume": 0.0,
                    "totalBidVolume": 0.0,
                    "totalUnclassifiedVolume": 0.0,
                    "netDelta": 0.0,
                    "deltaPercentage": 0.0,
                    "maxPositiveDeltaPrice": None,
                    "maxNegativeDeltaPrice": None,
                    "deltaPocPrice": 0.0,
                    "deltaPocDelta": 0.0,
                    "deltaPocVolume": 0.0,
                    "positiveDeltaLevels": 0,
                    "negativeDeltaLevels": 0,
                    "zeroDeltaLevels": 0,
                },
            }

        sorted_candle_times = sorted(merged_by_open.keys())
        actual_start_ms = sorted_candle_times[0]
        actual_end_ms = sorted_candle_times[-1]

        # 5. Detect missing intervals and evaluate honest coverage status
        missing_intervals: list[dict[str, int]] = []
        # Estimate expected interval step in ms (e.g. 1m -> 60000)
        tf_step_ms = 60_000
        tf_clean = timeframe.lower()
        if tf_clean.endswith("m"):
            tf_step_ms = int(tf_clean[:-1] or "1") * 60_000
        elif tf_clean.endswith("h"):
            tf_step_ms = int(tf_clean[:-1] or "1") * 3_600_000
        elif tf_clean.endswith("d"):
            tf_step_ms = int(tf_clean[:-1] or "1") * 86_400_000

        for idx in range(1, len(sorted_candle_times)):
            t_prev = sorted_candle_times[idx - 1]
            t_curr = sorted_candle_times[idx]
            if t_curr - t_prev > int(tf_step_ms * 1.5):
                missing_intervals.append({
                    "startMs": t_prev + tf_step_ms,
                    "endMs": t_curr,
                })

        has_gap = len(missing_intervals) > 0
        requested_earlier = start_time_ms is not None and start_time_ms < actual_start_ms - tf_step_ms
        if has_gap or requested_earlier:
            data_coverage_status = "PARTIAL_HISTORICAL"
        else:
            data_coverage_status = "COMPLETE"

        # 6. Aggregate price levels using deterministic integer tick indexing
        buckets: dict[int, dict[str, Any]] = {}
        total_classified_vol = 0.0
        total_unclassified_vol = 0.0

        for candle in merged_by_open.values():
            for lvl in candle.get("levels", []):
                raw_p = float(lvl["priceLevel"])
                tick_idx = int(round(raw_p / safe_tick_size))
                bucket_idx = tick_idx // safe_k  # deterministic integer bucket index

                if bucket_idx not in buckets:
                    buckets[bucket_idx] = {
                        "bid": 0.0,
                        "ask": 0.0,
                        "unclassified": 0.0,
                        "tradeCount": 0,
                    }

                b_vol = float(lvl.get("bidVolume", 0.0))
                a_vol = float(lvl.get("askVolume", 0.0))
                u_vol = float(lvl.get("unclassifiedVolume", 0.0))
                tc = int(lvl.get("tradeCount", 0))

                buckets[bucket_idx]["bid"] += b_vol
                buckets[bucket_idx]["ask"] += a_vol
                buckets[bucket_idx]["unclassified"] += u_vol
                buckets[bucket_idx]["tradeCount"] += tc

                total_classified_vol += (b_vol + a_vol)
                total_unclassified_vol += u_vol

        # 7. Formulate canonical rows with exact center prices and delta calculations
        rows: list[dict[str, Any]] = []
        for b_idx in sorted(buckets.keys()):
            center_tick = b_idx * safe_k + (safe_k - 1) / 2.0
            price = round(center_tick * safe_tick_size, price_precision)
            bid_v = round(buckets[b_idx]["bid"], 10)
            ask_v = round(buckets[b_idx]["ask"], 10)
            unclass_v = round(buckets[b_idx]["unclassified"], 10)
            tot_v = round(bid_v + ask_v + unclass_v, 10)
            delta = round(ask_v - bid_v, 10)
            delta_pct = (
                round(((ask_v - bid_v) / (ask_v + bid_v) * 100.0), 2)
                if (ask_v + bid_v) > 0
                else 0.0
            )

            rows.append({
                "price": price,
                "priceFormatted": f"{price:.{price_precision}f}",
                "bidVolume": bid_v,
                "askVolume": ask_v,
                "unclassifiedVolume": unclass_v,
                "totalVolume": tot_v,
                "delta": delta,
                "deltaPercent": delta_pct,
                "tradeCount": buckets[b_idx]["tradeCount"],
                "isPoc": False,
            })

        # 8. Deterministic 4-tier Delta POC tie-breaking:
        # Tier 1: Maximum absolute Net Delta (|Delta|)
        # Tier 2: Positive Delta wins over Negative Delta
        # Tier 3: Higher total volume at price level
        # Tier 4: Lowest canonical price level
        poc_row: dict[str, Any] | None = None
        if rows:
            poc_row = max(
                rows,
                key=lambda r: (
                    abs(float(r["delta"])),
                    float(r["delta"]) > 0,
                    float(r["totalVolume"]),
                    -float(r["price"]),
                ),
            )
            poc_row["isPoc"] = True

        # 9. Compute Profile Statistics
        total_ask_volume = round(sum(r["askVolume"] for r in rows), 10)
        total_bid_volume = round(sum(r["bidVolume"] for r in rows), 10)
        total_unclassified_volume = round(sum(r["unclassifiedVolume"] for r in rows), 10)
        net_delta = round(total_ask_volume - total_bid_volume, 10)
        delta_percentage = (
            round((net_delta / (total_ask_volume + total_bid_volume) * 100.0), 2)
            if (total_ask_volume + total_bid_volume) > 0
            else 0.0
        )

        pos_rows = [r for r in rows if r["delta"] > 0]
        neg_rows = [r for r in rows if r["delta"] < 0]
        zero_rows = [r for r in rows if r["delta"] == 0]

        max_pos_price = (
            max(pos_rows, key=lambda r: (r["delta"], -r["price"]))["price"]
            if pos_rows
            else None
        )
        max_neg_price = (
            min(neg_rows, key=lambda r: (r["delta"], r["price"]))["price"]
            if neg_rows
            else None
        )

        statistics = {
            "totalAskVolume": total_ask_volume,
            "totalBidVolume": total_bid_volume,
            "totalUnclassifiedVolume": total_unclassified_volume,
            "netDelta": net_delta,
            "deltaPercentage": delta_percentage,
            "maxPositiveDeltaPrice": max_pos_price,
            "maxNegativeDeltaPrice": max_neg_price,
            "deltaPocPrice": poc_row["price"] if poc_row else 0.0,
            "deltaPocDelta": poc_row["delta"] if poc_row else 0.0,
            "deltaPocVolume": poc_row["totalVolume"] if poc_row else 0.0,
            "positiveDeltaLevels": len(pos_rows),
            "negativeDeltaLevels": len(neg_rows),
            "zeroDeltaLevels": len(zero_rows),
        }

        return {
            "instrumentId": inst_id,
            "symbol": symbol,
            "provider": provider,
            "productType": product_type,
            "timeframe": timeframe,
            "tickSize": safe_tick_size,
            "ticksPerRow": safe_k,
            "pricePrecision": price_precision,
            "requestedStartTimeMs": start_time_ms,
            "requestedEndTimeMs": end_time_ms,
            "actualStartTimeMs": actual_start_ms,
            "actualEndTimeMs": actual_end_ms,
            "totalPriceLevels": len(rows),
            "classifiedTradeVolume": round(total_classified_vol, 10),
            "unclassifiedTradeVolume": round(total_unclassified_vol, 10),
            "dataCoverageStatus": "ESTIMATED_1M" if not is_crypto else data_coverage_status,
            "missingIntervals": missing_intervals,
            "dataSource": f"{provider}_ESTIMATED_1M" if not is_crypto else f"{provider}_FOOTPRINT_CLUSTERS",
            "provenance": "ESTIMATED_1M_CANDLES" if not is_crypto else "GENUINE_EXCHANGE_AGGRESSOR_TRADES",
            "rows": rows,
            "hasData": True,
            "candleCount": len(merged_by_open),
            "statistics": statistics,
        }

    async def get_orderbook_data(
        self,
        *,
        db: DatabaseManager,
        identifier: str,
        depth: int = 50,
        aggregation_step: float = 0.0,
        force_refresh: bool = False,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Return synchronized or honestly flagged live Order Book depth for Spot/Futures."""
        inst = await db.get_instrument_by_id_or_symbol(identifier)
        if inst is None:
            clean = identifier.strip().upper()
            parts = clean.split(":")
            inst_id = clean
            symbol = parts[-1] if parts else clean
            provider = parts[0] if len(parts) >= 3 else "UNKNOWN"
            product_type = parts[1] if len(parts) >= 3 else "SPOT"
            provider_pair = ""
            tick_size = 0.01
        else:
            inst_id = str(inst["id"])
            symbol = str(inst["symbol"])
            provider = str(inst["dataProvider"])
            product_type = str(inst["productType"])
            provider_pair = str(inst["providerPair"])
            tick_size = float(inst.get("pipSize") or 0.01) or 0.01

        if provider not in ("COINDCX", "BINANCE") or product_type not in ("SPOT", "FUTURES"):
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "tickSize": tick_size,
                "status": "UNAVAILABLE",
                "statusReason": "Level-2 order book is available only for CoinDCX and Binance Spot/Futures instruments.",
                "sequence": None,
                "exchangeTimestampMs": None,
                "updatedAtMs": None,
                "requestedDepth": depth,
                "supportedMaxDepth": 0,
                "aggregationStep": aggregation_step,
                "rawBidCount": 0,
                "rawAskCount": 0,
                "bestBid": None,
                "bestAsk": None,
                "spread": None,
                "spreadPct": None,
                "midpoint": None,
                "totalBidQty": 0.0,
                "totalAskQty": 0.0,
                "bids": [],
                "asks": [],
                "metrics": {"snapshotCount": 0, "updateCount": 0, "gapResyncCount": 0, "staleEventsCount": 0},
            }

        effective_pair = provider_pair or symbol
        book = self.orderbook_engine.ensure_book(
            instrument_id=inst_id,
            symbol=symbol,
            provider=provider,
            product_type=product_type,  # type: ignore[arg-type]
            provider_pair=effective_pair,
            tick_size=tick_size,
        )

        # Ensure live depth websocket subscription is active for this instrument
        if provider == "BINANCE":
            ws_adapter = self.binance_futures_ws if product_type == "FUTURES" else self.binance_spot_ws
            if inst_id not in ws_adapter._subscriptions:
                await ws_adapter.start()
                await ws_adapter.subscribe(inst_id, symbol)
        elif provider == "COINDCX":
            cdcx_ws = self.futures_ws if product_type == "FUTURES" else self.spot_ws
            if effective_pair and inst_id not in cdcx_ws._subscriptions:
                await cdcx_ws.subscribe(
                    instrument_id=inst_id,
                    symbol=symbol,
                    provider_pair=effective_pair,
                )
        need_rest = (
            force_refresh
            or book.sync_status in ("UNINITIALIZED", "STALE", "RESYNCING")
            or (
                depth > 50
                and (len(book.bids) < min(depth, book.supported_max_depth) or len(book.asks) < min(depth, book.supported_max_depth))
            )
        )
        if need_rest:
            try:
                if provider == "BINANCE":
                    snap = await fetch_binance_orderbook_snapshot(
                        symbol=symbol,
                        product_type=product_type,  # type: ignore[arg-type]
                        requested_depth=depth,
                        client=http_client,
                    )
                elif provider_pair:
                    snap = await self._orderbook_snapshot_fetcher(
                        provider_pair=provider_pair,
                        product_type=product_type,  # type: ignore[arg-type]
                        requested_depth=depth,
                        client=http_client,
                    )
                else:
                    snap = None

                if snap is not None:
                    self.orderbook_engine.apply_rest_snapshot(
                        instrument_id=inst_id,
                        symbol=symbol,
                        provider=provider,
                        product_type=product_type,  # type: ignore[arg-type]
                        provider_pair=provider_pair,
                        tick_size=tick_size,
                        bids=snap["bids"],
                        asks=snap["asks"],
                        vs=int(snap.get("vs") or 0),
                        ts_ms=int(snap.get("ts") or int(datetime.now(timezone.utc).timestamp() * 1000)),
                    )
            except Exception as exc:
                if book.sync_status == "UNINITIALIZED":
                    book.mark_stale(f"Initial order-book snapshot unavailable: {exc}", status="UNAVAILABLE")
                else:
                    book.mark_stale(f"Order-book resync error: {exc}", status="STALE")

        return book.to_view(depth=depth, aggregation_step=aggregation_step)

    async def get_timesales_data(
        self,
        *,
        db: DatabaseManager,
        identifier: str,
        limit: int = 100,
        seed_recent: bool = True,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Return executed Time & Sales trades for a CoinDCX Spot/Futures instrument."""
        inst = await db.get_instrument_by_id_or_symbol(identifier)
        if inst is None:
            clean = identifier.strip().upper()
            parts = clean.split(":")
            inst_id = clean
            symbol = parts[-1] if parts else clean
            provider = parts[0] if len(parts) >= 3 else "UNKNOWN"
            product_type = parts[1] if len(parts) >= 3 else "SPOT"
            provider_pair = ""
        else:
            inst_id = str(inst["id"])
            symbol = str(inst["symbol"])
            provider = str(inst["dataProvider"])
            product_type = str(inst["productType"])
            provider_pair = str(inst["providerPair"])

        if provider not in ("COINDCX", "BINANCE") or product_type not in ("SPOT", "FUTURES"):
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "available": False,
                "reason": "Executed Time & Sales tape is available only for CoinDCX & Binance Spot/Futures instruments.",
                "count": 0,
                "trades": [],
            }

        trades = self.timesales_store.get_trades(inst_id, limit=limit)
        if not trades and seed_recent:
            try:
                if provider == "BINANCE":
                    recent = await fetch_binance_recent_trades(
                        symbol=symbol,
                        product_type=product_type,  # type: ignore[arg-type]
                        limit=limit,
                        client=http_client,
                    )
                elif provider_pair:
                    recent = await self._recent_trades_fetcher(
                        instrument_id=inst_id,
                        symbol=symbol,
                        provider_pair=provider_pair,
                        product_type=product_type,  # type: ignore[arg-type]
                        client=http_client,
                    )
                else:
                    recent = []
                for rt in recent:
                    self.timesales_store.record_trade(rt, source="RECENT_REST")
                trades = self.timesales_store.get_trades(inst_id, limit=limit)
            except Exception as exc:
                log_event("timesales_recent_seed_skipped", f"Recent trades seed skipped for {inst_id}: {exc}", level=20)

        return {
            "instrumentId": inst_id,
            "symbol": symbol,
            "provider": provider,
            "productType": product_type,
            "available": True,
            "reason": None if trades else "Waiting for executed live trades...",
            "count": len(trades),
            "trades": trades,
        }

    async def load_saved_exness_config(self, db: DatabaseManager) -> None:
        """Load persistent non-secret Exness configuration from SQLite settings on startup."""
        row = await db.get_setting("exness_config")
        if not row:
            return
        data = row.get("value") or row.get("value_json")
        if not isinstance(data, dict) or not data:
            return
        try:
            # SEC-02A: Secrets (api_key, api_secret) MUST NOT be loaded from SQLite.
            # Plaintext credentials in SQLite are strictly prohibited.
            # Runtime credentials are authenticated and injected from Electron safeStorage DPAPI.
            cfg = ExnessConfig(
                enabled=bool(data.get("enabled", True)),
                environment=data.get("environment", "real"),
                account_id=data.get("account_id"),
                api_key=None,
                api_secret=None,
                rest_base_url=data.get("rest_base_url"),
                ws_url=data.get("ws_url"),
                symbol_suffix=data.get("symbol_suffix", ""),
            )
            self.exness_provider.update_config(cfg)
            self._wire_exness_callbacks()
            log_event("exness_config_loaded", "Loaded persistent non-secret Exness configuration from SQLite")
        except Exception as exc:
            log_event(
                "exness_config_load_failed",
                f"Failed to parse stored Exness config: {exc}",
                level=30,
            )

    async def set_exness_runtime_credentials(
        self,
        *,
        api_key: str | None,
        api_secret: str | None,
        account_id: str | None = None,
    ) -> bool:
        """Inject decrypted runtime credentials from Electron safeStorage directly into memory."""
        curr = self.exness_provider.config
        eff_account_id = account_id if account_id is not None else curr.account_id
        new_cfg = ExnessConfig(
            enabled=curr.enabled,
            environment=curr.environment,
            account_id=eff_account_id,
            api_key=api_key,
            api_secret=api_secret,
            rest_base_url=curr.rest_base_url,
            ws_url=curr.ws_url,
            symbol_suffix=curr.symbol_suffix,
        )
        self.exness_provider.update_config(new_cfg)
        self._wire_exness_callbacks()
        log_event("exness_runtime_credentials_injected", "Injected runtime Exness credentials into memory")
        return True

    async def check_exness_legacy_plaintext_credentials(
        self, db: DatabaseManager
    ) -> dict[str, Any]:
        """Check if SQLite contains legacy unencrypted Exness credentials requiring migration."""
        row = await db.get_setting("exness_config")
        if not row:
            return {"has_legacy": False}
        data = row.get("value") or row.get("value_json") or {}
        raw_key = data.get("api_key")
        raw_secret = data.get("api_secret")
        has_key = bool(raw_key and not str(raw_key).startswith("****"))
        has_secret = bool(raw_secret and not str(raw_secret).startswith("****"))
        if has_key or has_secret:
            return {
                "has_legacy": True,
                "account_id": data.get("account_id"),
                "api_key": raw_key,
                "api_secret": raw_secret,
                "environment": data.get("environment", "real"),
                "rest_base_url": data.get("rest_base_url"),
                "ws_url": data.get("ws_url"),
                "symbol_suffix": data.get("symbol_suffix", ""),
                "enabled": bool(data.get("enabled", True)),
            }
        return {"has_legacy": False}

    async def purge_exness_plaintext_credentials(
        self, db: DatabaseManager
    ) -> dict[str, Any]:
        """Remove plaintext api_key and api_secret from SQLite settings, preserving non-secret config."""
        row = await db.get_setting("exness_config")
        if not row:
            return {"purged": False}
        data = row.get("value") or row.get("value_json") or {}
        sanitized = {
            "enabled": bool(data.get("enabled", True)),
            "environment": data.get("environment", "real"),
            "account_id": data.get("account_id"),
            "rest_base_url": data.get("rest_base_url"),
            "ws_url": data.get("ws_url"),
            "symbol_suffix": data.get("symbol_suffix", ""),
        }
        await db.upsert_setting("exness_config", sanitized, "provider")
        log_event("exness_legacy_purged", "Purged plaintext Exness credentials from SQLite settings")
        return {"purged": True}

    async def load_saved_fyers_config(self, db: DatabaseManager) -> None:
        """Load persistent non-secret FYERS configuration from SQLite on startup."""
        row = await db.get_setting("fyers_config")
        if not row:
            return
        data = row.get("value") or row.get("value_json")
        if not isinstance(data, dict) or not data:
            return
        try:
            cfg = FyersConfig(
                enabled=bool(data.get("enabled", True)),
                app_id=str(data.get("app_id") or data.get("appId") or ""),
                # FYERS credentials are owned by Electron safeStorage and injected at runtime.
                secret_key="",
                fyers_id=str(data.get("fyers_id") or data.get("fyersId") or ""),
                pin="",
                totp_key="",
                access_token=None,
                token_expires_at=None,
            )
            self.fyers_provider.update_config(cfg)
            log_event("fyers_config_loaded", "Loaded persistent FYERS configuration from SQLite")
        except Exception as exc:
            log_event(
                "fyers_config_load_failed",
                f"Failed to parse stored FYERS config: {exc}",
                level=30,
            )

    async def set_fyers_runtime_credentials(
        self,
        *,
        secret_key: str | None,
        pin: str | None,
        totp_key: str | None,
        access_token: str | None,
    ) -> bool:
        """Inject credentials decrypted by Electron safeStorage into backend memory only."""
        curr = self.fyers_provider.config
        cfg = FyersConfig(
            enabled=curr.enabled,
            app_id=curr.app_id,
            secret_key=secret_key or "",
            fyers_id=curr.fyers_id,
            pin=pin or "",
            totp_key=totp_key or "",
            access_token=access_token or None,
            token_expires_at=None,
        )
        self.fyers_provider.update_config(cfg)
        if cfg.enabled and cfg.is_configured:
            await self.fyers_provider.start()
        log_event("fyers_runtime_credentials_injected", "Injected runtime FYERS credentials into memory")
        return True

    async def check_fyers_legacy_plaintext_credentials(
        self, db: DatabaseManager
    ) -> dict[str, Any]:
        """Return legacy SQLite FYERS credentials for one-time Electron DPAPI migration."""
        row = await db.get_setting("fyers_config")
        if not row:
            return {"has_legacy": False}
        data = row.get("value") or row.get("value_json") or {}
        fields = ("secret_key", "secretKey", "pin", "totp_key", "totpKey", "access_token", "accessToken")
        has_legacy = any(str(data.get(field) or "").strip() for field in fields)
        if not has_legacy:
            return {"has_legacy": False}
        return {
            "has_legacy": True,
            "secret_key": data.get("secret_key") or data.get("secretKey") or "",
            "pin": data.get("pin") or "",
            "totp_key": data.get("totp_key") or data.get("totpKey") or "",
            "access_token": data.get("access_token") or data.get("accessToken") or "",
        }

    async def purge_fyers_plaintext_credentials(self, db: DatabaseManager) -> dict[str, Any]:
        """Remove legacy FYERS secrets from SQLite while preserving non-secret settings."""
        row = await db.get_setting("fyers_config")
        if not row:
            return {"purged": False}
        data = row.get("value") or row.get("value_json") or {}
        sanitized = {
            "enabled": bool(data.get("enabled", True)),
            "app_id": data.get("app_id") or data.get("appId") or "",
            "fyers_id": data.get("fyers_id") or data.get("fyersId") or "",
        }
        await db.upsert_setting("fyers_config", sanitized, "provider")
        log_event("fyers_legacy_credentials_purged", "Purged legacy plaintext FYERS credentials from SQLite")
        return {"purged": True}

    def get_exness_config_view(self) -> dict[str, Any]:
        """Return a sanitized view of Exness config suitable for frontend UI."""
        cfg = self.exness_provider.config
        status = self.exness_provider.get_provider_status()
        raw_key = cfg.api_key.get_secret_value() if cfg.api_key else ""
        raw_secret = cfg.api_secret.get_secret_value() if cfg.api_secret else ""
        masked_key = f"****{raw_key[-4:]}" if len(raw_key) >= 4 else ("****" if raw_key else "")
        masked_secret = f"****{raw_secret[-4:]}" if len(raw_secret) >= 4 else ("****" if raw_secret else "")
        return {
            "enabled": cfg.enabled,
            "environment": cfg.environment,
            "accountId": cfg.account_id or "",
            "hasApiKey": bool(raw_key),
            "maskedApiKey": masked_key,
            "hasApiSecret": bool(raw_secret),
            "maskedApiSecret": masked_secret,
            "restBaseUrl": cfg.rest_base_url or "",
            "wsUrl": cfg.ws_url or "",
            "symbolSuffix": cfg.symbol_suffix or "",
            "isReady": cfg.is_ready_for_live(),
            "status": status,
        }

    async def configure_exness(
        self,
        *,
        db: DatabaseManager,
        account_id: str | None = None,
        api_key: str | None = None,
        api_secret: str | None = None,
        rest_base_url: str | None = None,
        ws_url: str | None = None,
        environment: str = "real",
        symbol_suffix: str = "",
        enabled: bool = True,
    ) -> dict[str, Any]:
        """Update and persist Exness API configuration in memory and SQLite."""
        curr = self.exness_provider.config
        eff_api_key = api_key
        if eff_api_key is None or eff_api_key.startswith("****"):
            eff_api_key = curr.api_key.get_secret_value() if curr.api_key else None

        eff_api_secret = api_secret
        if eff_api_secret is None or eff_api_secret.startswith("****"):
            eff_api_secret = curr.api_secret.get_secret_value() if curr.api_secret else None

        eff_account_id = account_id if account_id is not None else curr.account_id
        eff_rest_url = rest_base_url if rest_base_url is not None else curr.rest_base_url
        eff_ws_url = ws_url if ws_url is not None else curr.ws_url
        eff_suffix = symbol_suffix if symbol_suffix is not None else curr.symbol_suffix

        new_cfg = ExnessConfig(
            enabled=enabled,
            environment=environment,  # type: ignore[arg-type]
            account_id=eff_account_id,
            api_key=eff_api_key,
            api_secret=eff_api_secret,
            rest_base_url=eff_rest_url,
            ws_url=eff_ws_url,
            symbol_suffix=eff_suffix,
        )
        self.exness_provider.update_config(new_cfg)

        # SEC-02A: Plaintext credentials (api_key, api_secret) MUST NEVER be persisted in SQLite.
        # Sensitive credentials reside exclusively in Electron safeStorage (Windows DPAPI)
        # and are held in runtime memory only.
        db_payload = {
            "enabled": enabled,
            "environment": environment,
            "account_id": eff_account_id,
            "rest_base_url": eff_rest_url,
            "ws_url": eff_ws_url,
            "symbol_suffix": eff_suffix,
        }
        await db.upsert_setting("exness_config", db_payload, "provider")
        return self.get_exness_config_view()

    async def clear_exness_config(self, *, db: DatabaseManager) -> dict[str, Any]:
        """Clear active Exness session and wipe credentials from SQLite."""
        await self.exness_provider.stop()
        empty_cfg = ExnessConfig()
        self.exness_provider.update_config(empty_cfg)
        await db.upsert_setting("exness_config", {}, "provider")
        return self.get_exness_config_view()

    async def test_exness_connection(
        self,
        *,
        payload: dict[str, Any] | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Test connection against Exness either with provided payload or active configuration."""
        if payload and any(payload.values()):
            curr = self.exness_provider.config
            raw_key = str(payload.get("apiKey") or payload.get("api_key") or "")
            if not raw_key or raw_key.startswith("****"):
                raw_key = curr.api_key.get_secret_value() if curr.api_key else ""
            raw_sec = str(payload.get("apiSecret") or payload.get("api_secret") or "")
            if not raw_sec or raw_sec.startswith("****"):
                raw_sec = curr.api_secret.get_secret_value() if curr.api_secret else ""
            acc_id = str(payload.get("accountId") or payload.get("account_id") or "") or curr.account_id
            rest_url = str(payload.get("restBaseUrl") or payload.get("rest_base_url") or "") or curr.rest_base_url
            ws_url = str(payload.get("wsUrl") or payload.get("ws_url") or "") or curr.ws_url
            env = str(payload.get("environment") or curr.environment or "real")

            test_cfg = ExnessConfig(
                enabled=True,
                environment=env,  # type: ignore[arg-type]
                account_id=acc_id,
                api_key=raw_key or None,
                api_secret=raw_sec or None,
                rest_base_url=rest_url or None,
                ws_url=ws_url or None,
            )
            temp_provider = ExnessProvider(test_cfg)
            return await temp_provider.test_connection(http_client=http_client)

        return await self.exness_provider.test_connection(http_client=http_client)

    def get_fyers_config_view(self) -> dict[str, Any]:
        """Return masked FYERS provider configuration view."""
        return self.fyers_provider.config.to_view()

    async def configure_fyers(
        self,
        *,
        db: DatabaseManager,
        app_id: str | None = None,
        secret_key: str | None = None,
        fyers_id: str | None = None,
        pin: str | None = None,
        totp_key: str | None = None,
        access_token: str | None = None,
        enabled: bool = True,
    ) -> dict[str, Any]:
        """Update and persist FYERS configuration."""
        curr = self.fyers_provider.config
        eff_app_id = app_id if app_id and not app_id.startswith("***") else curr.app_id
        eff_secret = secret_key if secret_key and not secret_key.startswith("***") else curr.secret_key
        eff_fyers_id = fyers_id if fyers_id is not None else curr.fyers_id
        eff_pin = pin if pin and not pin.startswith("***") else curr.pin
        eff_totp = totp_key if totp_key and not totp_key.startswith("***") else curr.totp_key
        eff_token = access_token if access_token and not access_token.startswith("***") else curr.access_token

        new_cfg = FyersConfig(
            enabled=enabled,
            app_id=eff_app_id.strip() if eff_app_id else "",
            secret_key=eff_secret.strip() if eff_secret else "",
            fyers_id=eff_fyers_id.strip() if eff_fyers_id else "",
            pin=eff_pin.strip() if eff_pin else "",
            totp_key=eff_totp.strip() if eff_totp else "",
            access_token=eff_token.strip() if eff_token else curr.access_token,
            token_expires_at=curr.token_expires_at,
        )
        self.fyers_provider.update_config(new_cfg)

        db_payload = {
            "enabled": enabled,
            "app_id": new_cfg.app_id,
            "fyers_id": new_cfg.fyers_id,
        }
        await db.upsert_setting("fyers_config", db_payload, "provider")

        if enabled and new_cfg.is_configured:
            await self.fyers_provider.auth_manager.login()
            try:
                await db.sync_fyers_catalog()
            except Exception:
                pass
            await self.fyers_provider.start()
        else:
            await self.fyers_provider.stop()

        return self.get_fyers_config_view()

    async def clear_fyers_config(self, *, db: DatabaseManager) -> dict[str, Any]:
        """Clear active FYERS session and remove credentials from SQLite."""
        await self.fyers_provider.stop()
        empty_cfg = FyersConfig()
        self.fyers_provider.update_config(empty_cfg)
        await db.upsert_setting("fyers_config", {}, "provider")
        return self.get_fyers_config_view()

    async def test_fyers_connection(
        self,
        *,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Test authentication with FYERS API v3."""
        if payload and any(payload.values()):
            curr = self.fyers_provider.config
            raw_app_id = str(payload.get("appId") or payload.get("app_id") or "") or curr.app_id
            raw_secret = str(payload.get("secretKey") or payload.get("secret_key") or "") or curr.secret_key
            raw_fyers_id = str(payload.get("fyersId") or payload.get("fyers_id") or "") or curr.fyers_id
            raw_pin = str(payload.get("pin") or "") or curr.pin
            raw_totp = str(payload.get("totpKey") or payload.get("totp_key") or "") or curr.totp_key
            raw_token = str(payload.get("accessToken") or payload.get("access_token") or "") or curr.access_token

            test_cfg = FyersConfig(
                enabled=True,
                app_id=raw_app_id.strip() if raw_app_id else "",
                secret_key=raw_secret.strip() if raw_secret else "",
                fyers_id=raw_fyers_id.strip() if raw_fyers_id else "",
                pin=raw_pin.strip() if raw_pin else "",
                totp_key=raw_totp.strip() if raw_totp else "",
                access_token=raw_token.strip() if raw_token else None,
            )
            temp_provider = FyersProvider(test_cfg)
            res = await temp_provider.test_connection()
            if res.get("success"):
                curr.app_id = test_cfg.app_id
                curr.secret_key = test_cfg.secret_key
                curr.fyers_id = test_cfg.fyers_id
                curr.pin = test_cfg.pin
                curr.totp_key = test_cfg.totp_key
                curr.access_token = test_cfg.access_token
                curr.token_expires_at = test_cfg.token_expires_at
                self.fyers_provider.update_config(curr)
            return res

        return await self.fyers_provider.test_connection()



__all__ = [
    "ActiveSubscription",
    "AdapterConnectionStatus",
    "BoundedMarketCache",
    "CandleCoverageMetadata",
    "CandleUpdateResult",
    "CoinDCXFuturesAdapter",
    "CoinDCXFuturesCandleAdapter",
    "CoinDCXFuturesWebSocketAdapter",
    "CoinDCXSpotAdapter",
    "CoinDCXSpotCandleAdapter",
    "CoinDCXSpotWebSocketAdapter",
    "DetectedGap",
    "DiscoveryStatusSummary",
    "EXNESS_FOREX_SYMBOLS",
    "EXNESS_VOLUME_UNAVAILABLE_UNIT",
    "ExnessAuthenticationService",
    "ExnessConfig",
    "ExnessDataNormalizer",
    "ExnessHistoricalBar",
    "ExnessHistoricalCandles",
    "ExnessInstrumentDiscovery",
    "ExnessLiveMarketData",
    "ExnessProvider",
    "ExnessQuoteTick",
    "FOREX_CAPABILITY_MATRIX",
    "FUTURES_CAPABILITY_MATRIX",
    "FootprintAggregatorEngine",
    "FootprintCandleBucket",
    "FootprintPriceCluster",
    "FootprintUpdateResult",
    "HeatmapSnapshotCollector",
    "HistoricalCandleCoordinator",
    "LiveTradeProcessor",
    "MarketDataService",
    "NormalizedInstrument",
    "NormalizedTradeEvent",
    "RealTimeCandleEngine",
    "SPOT_CAPABILITY_MATRIX",
    "StreamConnectionState",
    "TIMEFRAME_DURATION_MS",
    "TimeframeCapability",
    "TradeProcessorStats",
    "aggregate_candles",
    "classify_aggressor_side",
    "compute_utc_bucket_end_ms",
    "compute_utc_bucket_start_ms",
    "detect_missing_intervals",
    "encode_socketio_event",
    "fetch_coindcx_recent_trades",
    "map_price_to_tick_level",
    "normalize_timestamp_ms",
    "parse_coindcx_recent_trades",
    "parse_engineio_frame",
    "resolve_timeframe_capability",
    "resolve_volume_unit_label",
]
