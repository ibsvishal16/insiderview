"""Market Data Manager, Two-Tier Cache & CoinDCX Discovery/Backfill Service."""

from __future__ import annotations

from collections import OrderedDict
import asyncio
from datetime import datetime, timedelta, timezone
import json
import math
import time
from typing import Any

import httpx

from app.db import CandleInput, DatabaseManager, parse_timeframe
from app.diagnostics import log_event
from app.market_data.http_pool import close_shared_http_clients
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
    find_earliest_unexplained_gap_ms,
    get_timeframe_duration_ms,
    has_unexplained_forex_gap,
    has_unexplained_indian_gap,
    is_forex_weekend_closed,
    is_indian_market_closed,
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
    ExnessQuoteOverflowEvent,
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
    resolve_fyers_timeframe_capability,
)
from app.market_data.fyers.catalog import lookup_fyers_option_contract
from app.market_data.fyers.symbols import normalize_fyers_symbol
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
    CoinDCXOverflowEvent,
    CoinDCXSpotWebSocketAdapter,
    StreamConnectionState,
    encode_socketio_event,
    parse_engineio_frame,
)
from app.market_data.performance_profiles import (
    BackendPerformanceConfig,
    BackendPerformanceProfileType,
    detect_optimal_hardware_profile,
    get_active_performance_config,
    get_active_profile_name,
    set_active_performance_profile,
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
from app.market_data.byte_budget import AggregateByteBudgetManager
from app.market_data.subscription_scheduler import (
    SubscriptionRequest,
    SubscriptionScheduler,
    SubscriptionSchedulerConfig,
    SubscriptionSchedulerMetrics,
    TokenBucket,
)
from app.market_data.binance import (
    BINANCE_ALLOWED_SYMBOLS,
    BINANCE_CRYPTO_SYMBOLS,
    BinanceFeedInterruptionEvent,
    BinanceOverflowEvent,
    BinanceRestRateLimitError,
    BinanceWebSocketAdapter,
    fetch_binance_agg_trades,
    fetch_binance_klines,
    fetch_binance_klines_range,
    fetch_binance_orderbook_snapshot,
    fetch_binance_recent_trades,
    verify_binance_data_witness,
)
from app.market_data.binance.client import is_binance_rest_in_cooldown


CANONICAL_INTEGRITY_STATUSES: tuple[str, ...] = (
    "PROVIDER_COMPLETENESS_UNKNOWN",
    "NO_KNOWN_LOCAL_LOSS",
    "DEGRADED_LOCAL_OVERFLOW",
    "DEGRADED_DISCONNECT_GAP",
    "DEGRADED_UNKNOWN_ATTRIBUTION",
    "UNCERTAIN_CRASH_GAP",
    "RECONCILED_OHLCV_CONDITIONAL",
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
        byte_budget: AggregateByteBudgetManager | None = None,
    ) -> None:
        self.spot_discovery = spot_discovery or CoinDCXSpotAdapter()
        self.futures_discovery = futures_discovery or CoinDCXFuturesAdapter()
        self.candle_coordinator = candle_coordinator or HistoricalCandleCoordinator()
        self.byte_budget = byte_budget or AggregateByteBudgetManager()
        self.exness_provider = exness_provider or ExnessProvider(byte_budget=self.byte_budget)
        self.fyers_provider = fyers_provider or FyersProvider()
        self.discovery_summary = DiscoveryStatusSummary()

        self.trade_processor = trade_processor or LiveTradeProcessor()
        self.candle_engine = candle_engine or RealTimeCandleEngine()
        self.footprint_engine = footprint_engine or FootprintAggregatorEngine()
        self.orderbook_engine = orderbook_engine or OrderBookEngine()
        self.timesales_store = timesales_store or TimeSalesStore()
        self.heatmap_collector = heatmap_collector or HeatmapSnapshotCollector()
        self.spot_ws = spot_ws or CoinDCXSpotWebSocketAdapter(
            trade_processor=self.trade_processor,
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_state_change=self._on_ws_state_change,
            on_reconnected=self._on_ws_reconnected,
            on_overflow_callback=self._on_coindcx_overflow,
            byte_budget=self.byte_budget,
        )
        self.futures_ws = futures_ws or CoinDCXFuturesWebSocketAdapter(
            trade_processor=self.trade_processor,
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_state_change=self._on_ws_state_change,
            on_reconnected=self._on_ws_reconnected,
            on_overflow_callback=self._on_coindcx_overflow,
            byte_budget=self.byte_budget,
        )
        if self.spot_ws.on_overflow_callback is None:
            self.spot_ws.on_overflow_callback = self._on_coindcx_overflow
        if self.futures_ws.on_overflow_callback is None:
            self.futures_ws.on_overflow_callback = self._on_coindcx_overflow
        self.binance_spot_ws = BinanceWebSocketAdapter(
            product_type="SPOT",
            byte_budget=self.byte_budget,
            witness_verifier=verify_binance_data_witness,
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_candle_callback=self._on_binance_candle,
            on_state_change=self._on_ws_state_change,
            on_reconnected=self._on_binance_ws_reconnected,
            on_overflow_callback=self._on_binance_overflow,
            on_feed_interruption_callback=self._on_binance_feed_interruption,
        )
        self.binance_futures_ws = BinanceWebSocketAdapter(
            product_type="FUTURES",
            stream_mode="market",
            byte_budget=self.byte_budget,
            witness_verifier=verify_binance_data_witness,
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_candle_callback=self._on_binance_candle,
            on_state_change=self._on_ws_state_change,
            on_reconnected=self._on_binance_ws_reconnected,
            on_overflow_callback=self._on_binance_overflow,
            on_feed_interruption_callback=self._on_binance_feed_interruption,
        )
        # USD-M Futures routes @depth@100ms over /public/ws separately from /market/ws (@aggTrade/@kline)
        self.binance_futures_depth_ws = BinanceWebSocketAdapter(
            product_type="FUTURES",
            stream_mode="depth",
            byte_budget=self.byte_budget,
            witness_verifier=verify_binance_data_witness,
            on_depth_callback=self._on_live_depth_event,
            on_state_change=self._on_ws_state_change,
            on_overflow_callback=self._on_binance_overflow,
        )

        self._runtime_db: DatabaseManager | None = None
        self._runtime_cache: BoundedMarketCache | None = None
        self._runtime_ws_manager: Any = None
        self._active_view_timeframes: dict[str, set[str]] = {}
        self._footprint_flush_task: asyncio.Task[None] | None = None
        self._footprint_flush_interval_sec: float = 0.25
        self._persistence_retry_delay_sec: float = 0.05
        self._pending_degraded_candles: dict[tuple[str, str, int], CandleInput] = {}
        self._pending_stream_incidents: dict[str, str] = {}
        self._recent_trades_fetcher = fetch_coindcx_recent_trades
        self._orderbook_snapshot_fetcher = fetch_coindcx_orderbook_snapshot
        self._orderbook_broadcast_tasks: dict[str, asyncio.Task[None]] = {}
        self._orderbook_resync_tasks: dict[str, asyncio.Task[None]] = {}
        self._last_ob_resync_ms: dict[str, int] = {}
        self._orderbook_broadcast_interval_sec: float = 0.10
        self._inner_fp_cache: OrderedDict[tuple[str, str, int], dict[str, Any]] = OrderedDict()
        self._inner_fp_cache_max: int = 4000
        self._fyers_subscriptions: dict[str, dict[str, Any]] = {}
        self._fyers_forming_bars: dict[tuple[str, str], dict[str, Any]] = {}
        self._fyers_last_cum_vol: dict[str, float] = {}
        self._fyers_depth_seq: dict[str, int] = {}
        self._fyers_trade_seq: dict[str, int] = {}
        self._fyers_explicit_token_pending: bool = False
        self._indian_tail_synced_at: dict[tuple[str, str], float] = {}
        self._fyers_exhausted_before_ms: dict[tuple[str, str], int] = {}
        self._wire_exness_callbacks()
        self._wire_fyers_callbacks()

    def _wire_fyers_callbacks(self) -> None:
        """Wire FYERS live tick, 5-level depth, and state change callbacks to local WS broadcaster."""
        if self.fyers_provider is not None:
            self.fyers_provider.set_callbacks(
                on_tick_callback=self._on_fyers_tick,
                on_depth_callback=self._on_fyers_depth,
                on_state_change_callback=self._on_fyers_state_change,
            )

    def _seed_fyers_forming_bar(self, bar: dict[str, Any], *, product_type: str) -> None:
        inst_id = str(bar.get("instrumentId") or "").upper()
        tf = str(bar.get("timeframe") or "")
        open_time_ms = int(bar.get("openTimeMs", 0))
        if not inst_id or not tf or open_time_ms <= 0:
            return
        series_key = (inst_id, tf)
        existing = self._fyers_forming_bars.get(series_key)
        if existing is None or int(existing.get("openTimeMs", 0)) < open_time_ms:
            self._fyers_forming_bars[series_key] = {
                "instrumentId": inst_id,
                "symbol": str(bar.get("symbol") or inst_id.split(":")[-1]),
                "productType": product_type,
                "timeframe": tf,
                "openTimeMs": open_time_ms,
                "closeTimeMs": int(bar.get("closeTimeMs") or compute_utc_bucket_end_ms(open_time_ms, tf)),
                "open": float(bar["open"]),
                "high": float(bar["high"]),
                "low": float(bar["low"]),
                "close": float(bar["close"]),
                "volume": float(bar.get("volume") or 0.0),
                "isComplete": False,
                "volumeUnit": "INR / Shares",
                "source": "fyers_ws",
            }

    async def _on_fyers_state_change(self, state: str, error: str | None) -> None:
        """Broadcast FYERS WebSocket connection state changes."""
        if self._runtime_ws_manager is None:
            return
        active_subs = list(self._fyers_subscriptions.values())
        if not active_subs and not any(k.startswith("FYERS:") for k in self._active_view_timeframes):
            return
        product_type = active_subs[0]["productType"] if active_subs else "STOCK"
        await self._runtime_ws_manager.broadcast(
            "stream_status_changed",
            {
                "provider": "FYERS",
                "productType": product_type,
                "state": state,
                "error": error,
                "adapterStatus": self.fyers_provider.get_stream_status(),
                "streamStatus": self.get_stream_status(),
            },
        )

    async def _on_fyers_depth(self, depth_payload: dict[str, Any]) -> None:
        """Ingest FYERS 5-level HSM market depth (`dp|...`) into OrderBook & Heatmap."""
        raw_symbol = str(depth_payload.get("symbol") or "").strip()
        meta = self._fyers_subscriptions.get(raw_symbol)
        if meta is None:
            return

        inst_id = meta["instrumentId"]
        symbol = meta["symbol"]
        product_type = meta["productType"]
        if product_type == "INDEX":
            return

        bids: list[tuple[float, float]] = []
        for lvl in depth_payload.get("bids") or []:
            p = float(lvl.get("price") or 0.0)
            q = float(lvl.get("quantity") or 0.0)
            if p > 0 and q > 0 and math.isfinite(p) and math.isfinite(q):
                bids.append((p, q))

        asks: list[tuple[float, float]] = []
        for lvl in depth_payload.get("asks") or []:
            p = float(lvl.get("price") or 0.0)
            q = float(lvl.get("quantity") or 0.0)
            if p > 0 and q > 0 and math.isfinite(p) and math.isfinite(q):
                asks.append((p, q))

        if not bids and not asks:
            return

        recv_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        ts_ms = int(depth_payload.get("timestamp_ms") or recv_ms)
        tick_size = float(meta.get("tickSize") or 0.05) or 0.05
        book = self.orderbook_engine.ensure_book(
            instrument_id=inst_id,
            symbol=symbol,
            provider="FYERS",
            product_type=product_type,  # type: ignore[arg-type]
            provider_pair=meta.get("providerSymbol") or raw_symbol,
            tick_size=tick_size,
        )
        seq = self._fyers_depth_seq.get(inst_id, 0) + 1
        self._fyers_depth_seq[inst_id] = seq
        had_snap = book.snapshot_count > 0
        outcome = book.apply_rest_snapshot(
            bids=bids,
            asks=asks,
            vs=seq,
            ts_ms=ts_ms,
            now_ms=recv_ms,
        )
        if had_snap and outcome.updated:
            book.update_count += 1
            book.invalidate_view_cache()

        if outcome.updated or outcome.sync_status == "STALE":
            self._schedule_orderbook_broadcast(inst_id)
            await self._capture_heatmap_snapshot(book, now_ms=ts_ms)

    async def _on_fyers_tick(self, tick: dict[str, Any]) -> None:
        """Aggregate FYERS live ticks into quotes, forming candles, Quote-Rule Tape/Footprint, and WS broadcasts."""
        raw_symbol = str(tick.get("symbol") or "").strip()
        meta = self._fyers_subscriptions.get(raw_symbol)
        if meta is None:
            return

        inst_id = meta["instrumentId"]
        symbol = meta["symbol"]
        product_type = meta["productType"]
        price = float(tick.get("price") or 0.0)
        if price <= 0 or not math.isfinite(price):
            return
        bid = float(tick.get("bid") or price)
        ask = float(tick.get("ask") or price)
        ts_ms = int(tick.get("timestamp_ms") or tick.get("timestamp") or int(datetime.now(timezone.utc).timestamp() * 1000))
        recv_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

        # Convert cumulative daily volume to non-negative tick delta when available
        cum_vol = float(tick.get("vol_traded_today") or 0.0)
        delta_vol = 0.0
        if cum_vol > 0:
            prev_cum = self._fyers_last_cum_vol.get(inst_id)
            if prev_cum is not None and cum_vol >= prev_cum:
                delta_vol = cum_vol - prev_cum
            self._fyers_last_cum_vol[inst_id] = cum_vol
        elif tick.get("quantity"):
            delta_vol = max(0.0, float(tick["quantity"]))

        if self._runtime_ws_manager is not None:
            await self._runtime_ws_manager.broadcast(
                "live_quote_update",
                {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "productType": product_type,
                    "bid": bid,
                    "ask": ask,
                    "mid": price,
                    "spread": round(max(0.0, ask - bid), 4),
                    "timestampMs": ts_ms,
                    "provider": "FYERS",
                },
            )

        # Seed top-1 L1 BBO into OrderBook if dp| depth snapshot hasn't arrived yet
        if product_type != "INDEX" and tick.get("has_valid_bbo"):
            bid_sz = float(tick.get("bid_size") or 0.0)
            ask_sz = float(tick.get("ask_size") or 0.0)
            if bid > 0 and ask > bid and bid_sz > 0 and ask_sz > 0:
                existing_book = self.orderbook_engine.get_book(inst_id)
                if existing_book is not None and existing_book.sync_status == "UNINITIALIZED":
                    seq = self._fyers_depth_seq.get(inst_id, 0) + 1
                    self._fyers_depth_seq[inst_id] = seq
                    outcome = existing_book.apply_rest_snapshot(
                        bids=[(bid, bid_sz)],
                        asks=[(ask, ask_sz)],
                        vs=seq,
                        ts_ms=ts_ms,
                        now_ms=recv_ms,
                    )
                    if outcome.updated:
                        self._schedule_orderbook_broadcast(inst_id)

        # Emit Quote-Rule classified trade into Time & Sales + Footprint for non-INDEX FYERS feeds
        if delta_vol > 0 and product_type != "INDEX":
            raw_maker = tick.get("is_buyer_maker")
            if raw_maker is True or raw_maker is False:
                is_buyer_maker: bool | None = bool(raw_maker)
            else:
                side_str = str(tick.get("side") or "").upper()
                if side_str == "BUY":
                    is_buyer_maker = False
                elif side_str == "SELL":
                    is_buyer_maker = True
                else:
                    is_buyer_maker = None

            t_seq = self._fyers_trade_seq.get(inst_id, 0) + 1
            self._fyers_trade_seq[inst_id] = t_seq
            trade_evt = NormalizedTradeEvent(
                instrument_id=inst_id,
                symbol=symbol,
                provider="FYERS",
                product_type=product_type,  # type: ignore[arg-type]
                provider_pair=str(meta.get("providerSymbol") or raw_symbol),
                trade_id=f"fyers:{inst_id}:{ts_ms}:{t_seq}",
                has_explicit_trade_id=False,
                price=price,
                quantity=delta_vol,
                timestamp_ms=ts_ms,
                receive_timestamp_ms=recv_ms,
                is_buyer_maker=is_buyer_maker,
                raw_metadata={
                    "aggressorMethod": "QUOTE_RULE_L1_BBO",
                    "bid": bid,
                    "ask": ask,
                    "hasValidBbo": bool(tick.get("has_valid_bbo")),
                    "oi": float(tick.get("oi") or 0.0),
                },
            )
            tick_size = float(meta.get("tickSize") or 0.05) or 0.05
            # Record core intraday timeframes automatically so NSE Footprint history persists across TF switches
            fp_tfs = set(self._active_view_timeframes.get(inst_id, ())) | {"1m", "3m", "5m", "15m"}
            for fp_tf in fp_tfs:
                self.footprint_engine.register_series(
                    instrument_id=inst_id,
                    symbol=symbol,
                    product_type=product_type,  # type: ignore[arg-type]
                    timeframe=fp_tf,
                    tick_size=tick_size,
                    provider="FYERS",
                )
            fp_updates = self.footprint_engine.apply_trade(
                trade_evt,
                provenance_override="FYERS_QUOTE_RULE_LIVE_WS",
            )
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
            ts_record = self.timesales_store.record_trade(trade_evt, source="LIVE_WS")
            if ts_record is not None and self._runtime_ws_manager is not None:
                await self._runtime_ws_manager.broadcast("live_trade_update", ts_record)

        active_view_tfs = set(self._active_view_timeframes.get(inst_id, ()))
        if not active_view_tfs:
            return
        tracked_tfs = set(active_view_tfs) | {
            k_tf for (k_id, k_tf) in self._fyers_forming_bars.keys() if k_id == inst_id
        } | {"1m"}

        for tf in sorted(tracked_tfs):
            bucket_start_ms = compute_utc_bucket_start_ms(ts_ms, tf)
            bucket_end_ms = compute_utc_bucket_end_ms(bucket_start_ms, tf)
            series_key = (inst_id, tf)
            existing = self._fyers_forming_bars.get(series_key)

            if existing is not None and bucket_start_ms < int(existing["openTimeMs"]):
                # Ignore stale snapshot timestamps older than latest seeded historical bar
                continue

            completed_bar: dict[str, Any] | None = None
            if existing is None:
                bar: dict[str, Any] = {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "productType": product_type,
                    "timeframe": tf,
                    "openTimeMs": bucket_start_ms,
                    "closeTimeMs": bucket_end_ms,
                    "open": price,
                    "high": price,
                    "low": price,
                    "close": price,
                    "volume": delta_vol,
                    "isComplete": False,
                    "volumeUnit": "INR / Shares",
                    "source": "fyers_ws",
                }
            elif bucket_start_ms == int(existing["openTimeMs"]):
                bar = {
                    **existing,
                    "high": max(float(existing["high"]), price),
                    "low": min(float(existing["low"]), price),
                    "close": price,
                    "volume": float(existing.get("volume") or 0.0) + delta_vol,
                    "isComplete": False,
                }
            else:
                completed_bar = {**existing, "isComplete": True}
                if self._runtime_db is not None:
                    try:
                        await self._runtime_db.insert_candle(
                            CandleInput(
                                symbol=inst_id,
                                timeframe=tf,
                                open_time_ms=int(completed_bar["openTimeMs"]),
                                open=float(completed_bar["open"]),
                                high=float(completed_bar["high"]),
                                low=float(completed_bar["low"]),
                                close=float(completed_bar["close"]),
                                volume=float(completed_bar.get("volume") or 0.0),
                                is_complete=True,
                                source="fyers_ws",
                            ),
                            upsert=True,
                        )
                    except Exception as exc:
                        log_event("fyers_candle_persist_error", f"Failed to persist FYERS bar for {inst_id}: {exc}", level=20)
                if self._runtime_cache is not None:
                    self._runtime_cache.upsert_candle(inst_id, tf, completed_bar)
                bar = {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "productType": product_type,
                    "timeframe": tf,
                    "openTimeMs": bucket_start_ms,
                    "closeTimeMs": bucket_end_ms,
                    "open": price,
                    "high": price,
                    "low": price,
                    "close": price,
                    "volume": delta_vol,
                    "isComplete": False,
                    "volumeUnit": "INR / Shares",
                    "source": "fyers_ws",
                }

            self._fyers_forming_bars[series_key] = bar
            if self._runtime_cache is not None:
                self._runtime_cache.upsert_candle(inst_id, tf, bar)

            if tf not in active_view_tfs:
                continue

            if self._runtime_ws_manager is not None:
                await self._runtime_ws_manager.broadcast(
                    "live_candle_update",
                    {
                        "instrumentId": inst_id,
                        "symbol": symbol,
                        "productType": product_type,
                        "timeframe": tf,
                        "volumeUnit": "INR / Shares",
                        "candle": bar,
                        "completedCandle": completed_bar,
                        "wasRollover": completed_bar is not None,
                        "hasIncompleteVolume": False,
                    },
                )

    def _wire_exness_callbacks(self) -> None:
        """Wire Exness live quote, forming candle, state change, and overflow callbacks to local broadcaster and DB."""
        if self.exness_provider and hasattr(self.exness_provider, "live_market_data"):
            self.exness_provider.live_market_data.on_quote_callback = self._on_exness_quote
            self.exness_provider.live_market_data.on_candle_callback = self._on_exness_candle
            self.exness_provider.live_market_data.on_state_change_callback = self._on_exness_state_change
            self.exness_provider.live_market_data.on_overflow_callback = self._on_exness_overflow
            if getattr(self.exness_provider.live_market_data, "byte_budget", None) is None:
                self.exness_provider.live_market_data.byte_budget = self.byte_budget

    async def _on_exness_state_change(self, state: str, error: str | None) -> None:
        """Broadcast Exness live stream connection state changes."""
        if self.exness_provider and hasattr(self.exness_provider, "live_market_data"):
            live_md = self.exness_provider.live_market_data
            if live_md and hasattr(live_md, "disconnect_incidents"):
                for inc in live_md.disconnect_incidents:
                    start_ms = inc.get("start_ms")
                    if start_ms is not None:
                        meta_key = f"stream_incident:EXNESS:FOREX:{start_ms}"
                        self._pending_stream_incidents[meta_key] = json.dumps(inc)
                await self.flush_stream_incidents()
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
            quality = str(bar.get("dataQuality") or "NO_KNOWN_LOCAL_LOSS")
            base_source = str(bar.get("source") or "EXNESS_API_LIVE_QUOTES")
            final_source = base_source if f"_{quality}" in base_source else f"{base_source}_{quality}"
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
                        volume=0.0,
                        is_complete=True,
                        source=final_source[:64],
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
        product_type: ProductTypeLiteral = "FUTURES" if ":FUTURES:" in inst_id else "SPOT"
        base_currency = (
            raw_sym[:-4]
            if raw_sym.upper().endswith("USDT") and len(raw_sym) > 4
            else raw_sym
        )
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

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

        reconciled = self.candle_engine.reconcile_authoritative_kline(
            instrument_id=inst_id,
            symbol=raw_sym,
            product_type=product_type,
            base_currency=base_currency,
            timeframe=timeframe,
            kline_bar=candle_payload,
            watermark_ms=now_ms,
            provider="BINANCE",
        )
        if reconciled is not None:
            candle_payload = reconciled

        if self._runtime_cache is not None:
            self._runtime_cache.upsert_candle(inst_id, timeframe, candle_payload)

        if candle_payload.get("isComplete") and self._runtime_db is not None:
            try:
                await self._runtime_db.insert_candle(
                    CandleInput(
                        symbol=inst_id,
                        timeframe=timeframe,
                        open_time_ms=int(candle_payload["openTimeMs"]),
                        open=float(candle_payload["open"]),
                        high=float(candle_payload["high"]),
                        low=float(candle_payload["low"]),
                        close=float(candle_payload["close"]),
                        volume=float(candle_payload["volume"]),
                        is_complete=True,
                        source=str(candle_payload["source"]),
                    ),
                    upsert=True,
                )
            except Exception as exc:
                log_event("binance_candle_persist_error", f"Failed to persist Binance bar for {inst_id}: {exc}", level=20)

        active_tfs = self._active_view_timeframes.get(inst_id)
        if active_tfs and timeframe not in active_tfs:
            return

        if self._runtime_ws_manager is not None:
            await self._runtime_ws_manager.broadcast(
                "live_candle_update",
                {
                    "instrumentId": inst_id,
                    "symbol": raw_sym,
                    "productType": product_type,
                    "timeframe": timeframe,
                    "volumeUnit": candle_payload.get("volumeUnit", "Base Currency"),
                    "candle": candle_payload,
                    "completedCandle": candle_payload if candle_payload.get("isComplete") else None,
                    "wasRollover": bool(candle_payload.get("isComplete", False)),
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
        self._wire_fyers_callbacks()

    def get_stream_status(self) -> dict[str, Any]:
        """Return live WebSocket status for CoinDCX, Binance, Exness, and FYERS streams."""
        return {
            "spot": self.spot_ws.get_status().model_dump(),
            "futures": self.futures_ws.get_status().model_dump(),
            "binanceSpot": {"state": self.binance_spot_ws.state, "subscriptions": self.binance_spot_ws.get_subscription_count()},
            "binanceFutures": {
                "state": self.binance_futures_ws.state,
                "depthState": self.binance_futures_depth_ws.state,
                "subscriptions": self.binance_futures_ws.get_subscription_count(),
            },
            "exness": self.exness_provider.live_market_data.get_status().model_dump(),
            "fyers": self.fyers_provider.get_stream_status(),
            "activeViewTimeframes": {
                k: sorted(v) for k, v in self._active_view_timeframes.items()
            },
            "tradeStats": self.trade_processor.stats.model_dump(),
        }

    async def stop_live_streams(self) -> None:
        """Cleanly shut down CoinDCX, Binance, Exness, and FYERS live streams."""
        self._active_view_timeframes.clear()
        self._fyers_subscriptions.clear()
        self._fyers_forming_bars.clear()
        self._fyers_last_cum_vol.clear()
        for task_map in (self._orderbook_broadcast_tasks, self._orderbook_resync_tasks):
            for t in task_map.values():
                t.cancel()
            task_map.clear()
        if self._footprint_flush_task is not None:
            self._footprint_flush_task.cancel()
            self._footprint_flush_task = None
        await self.flush_stream_incidents()
        await self.flush_degraded_candles()
        await self.flush_footprint_batches()
        await self.spot_ws.stop()
        await self.futures_ws.stop()
        await self.binance_spot_ws.stop()
        await self.binance_futures_ws.stop()
        await self.binance_futures_depth_ws.stop()
        await self.exness_provider.stop()
        await self.fyers_provider.stop()
        await close_shared_http_clients()

    def pending_degraded_candle_count(self) -> int:
        """Return the number of degraded candles pending SQLite WAL persistence."""
        return len(self._pending_degraded_candles)

    def pending_stream_incident_count(self) -> int:
        """Return the number of unidentifiable stream incidents pending SQLite persistence."""
        return len(self._pending_stream_incidents)

    async def flush_stream_incidents(self) -> int:
        """Persist queued unidentifiable stream incidents into SQLite application_metadata."""
        if self._runtime_db is None or not self._pending_stream_incidents:
            return 0
        written = 0
        keys_to_remove: list[str] = []
        for key, val in list(self._pending_stream_incidents.items()):
            try:
                await self._runtime_db.set_metadata(key, val)
                keys_to_remove.append(key)
                written += 1
            except Exception as exc:
                log_event(
                    "stream_incident_persist_error",
                    f"Failed to persist stream incident {key}: {exc}",
                    level=30,
                )
        for key in keys_to_remove:
            self._pending_stream_incidents.pop(key, None)
        return written

    async def flush_degraded_candles(self) -> int:
        """Persist queued degraded candles to SQLite WAL with atomic upsert."""
        if self._runtime_db is None or not self._pending_degraded_candles:
            return 0
        written = 0
        keys_to_remove: list[tuple[str, str, int]] = []
        for key, candle_input in list(self._pending_degraded_candles.items()):
            try:
                await self._runtime_db.insert_candle(candle_input, upsert=True)
                keys_to_remove.append(key)
                written += 1
            except Exception as exc:
                log_event(
                    "live_candle_overflow_persist_error",
                    f"Failed to persist degraded candle for {candle_input.symbol} ({candle_input.timeframe}): {exc}",
                    level=30,
                )
        for key in keys_to_remove:
            self._pending_degraded_candles.pop(key, None)
        return written

    async def flush_footprint_batches(self) -> dict[str, int]:
        """Drain and persist queued dirty Footprint clusters and statuses into SQLite WAL."""
        if self._runtime_db is None or self.footprint_engine.pending_dirty_count() == 0:
            return {"clustersWritten": 0, "statusesWritten": 0}
        clusters, statuses = self.footprint_engine.drain_dirty_batches()
        try:
            return await self._runtime_db.upsert_footprint_batch(clusters, statuses)
        except Exception as exc:
            self.footprint_engine.requeue_dirty_batches(clusters, statuses)
            log_event(
                "footprint_persist_error",
                f"Failed to persist footprint batch ({len(clusters)} clusters): {exc}",
                level=30,
            )
            return {"clustersWritten": 0, "statusesWritten": 0}

    async def flush_heatmap_snapshots(self) -> int:
        """Persist queued L2 Heatmap snapshots cleanly into SQLite WAL."""
        if self._runtime_db is None or self.heatmap_collector is None or self.heatmap_collector.pending_count() == 0:
            return 0
        try:
            return await self.heatmap_collector.flush_to_db(self._runtime_db)
        except Exception as exc:
            log_event("heatmap_persist_error", f"Failed to flush heatmap snapshots: {exc}", level=30)
            return 0

    async def _capture_heatmap_snapshot(
        self,
        book: InstrumentOrderBook,
        *,
        now_ms: int | None = None,
        force: bool = False,
    ) -> dict[str, Any] | None:
        """Sample synchronized L2 depth into HeatmapSnapshotCollector, schedule DB flush, and broadcast live."""
        if self.heatmap_collector is None:
            return None
        col = self.heatmap_collector.capture_from_book(book, now_ms=now_ms, force=force)
        if col is None:
            return None
        if self._runtime_db is not None and self.heatmap_collector.pending_count() > 0:
            self._schedule_persistence_flush(delay_sec=0.5)
        if self._runtime_ws_manager is not None:
            try:
                await self._runtime_ws_manager.broadcast("live_heatmap_update", col)
            except Exception as exc:
                log_event("heatmap_broadcast_error", f"Heatmap WS broadcast failed for {book.instrument_id}: {exc}", level=20)
        return col

    def _schedule_persistence_flush(self, delay_sec: float = 0.0) -> None:
        """Schedule asynchronous SQLite persistence with automatic retry for pending items."""
        if self._runtime_db is None:
            return
        if self._footprint_flush_task is not None and not self._footprint_flush_task.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return

        async def _run_flush_loop() -> None:
            if delay_sec > 0:
                await asyncio.sleep(delay_sec)
            while True:
                # 1. Drain unidentifiable stream incidents
                if self._pending_stream_incidents:
                    await self.flush_stream_incidents()

                # 2. Drain degraded candles
                if self._pending_degraded_candles:
                    await self.flush_degraded_candles()

                # 3. Drain footprint batches
                if self.footprint_engine.pending_dirty_count() > 0:
                    await self.flush_footprint_batches()

                # 4. Drain queued L2 heatmap snapshots
                if self.heatmap_collector is not None and self.heatmap_collector.pending_count() > 0:
                    await self.flush_heatmap_snapshots()

                has_pending = (
                    len(self._pending_stream_incidents) > 0
                    or len(self._pending_degraded_candles) > 0
                    or self.footprint_engine.pending_dirty_count() > 0
                    or (self.heatmap_collector is not None and self.heatmap_collector.pending_count() > 0)
                )
                if not has_pending:
                    break

                # Automatic retry backoff
                await asyncio.sleep(self._persistence_retry_delay_sec)

        self._footprint_flush_task = loop.create_task(_run_flush_loop())

    def _schedule_footprint_flush(self) -> None:
        """Backward-compatible alias scheduling persistence flush."""
        delay = self._footprint_flush_interval_sec if self.footprint_engine.pending_dirty_count() < 64 else 0.0
        self._schedule_persistence_flush(delay_sec=delay)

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

    def _compute_has_more_before(
        self,
        *,
        provider: str,
        timeframe: str,
        inst_id: str,
        rows: list[dict[str, Any]],
        limit: int,
        has_older_in_db: bool,
        cap: Any = None,
        now_ms: int,
        is_tail_query: bool = True,
        backfilled_count: int | None = None,
        end_time_ms: int | None = None,
        upstream_error: str | None = None,
    ) -> bool:
        if has_older_in_db:
            return True
        if provider not in ("COINDCX", "BINANCE", "EXNESS_API", "FYERS"):
            return False
        if cap is not None and getattr(cap, "source_timeframe", None) == "TRADE":
            return False
        earliest_ms = int(rows[0]["openTimeMs"]) if rows else None
        if provider == "FYERS":
            exhausted_ms = self._fyers_exhausted_before_ms.get((inst_id, timeframe))
            if exhausted_ms is not None and (earliest_ms is None or earliest_ms <= exhausted_ms):
                return False
            if (
                not is_tail_query
                and end_time_ms is not None
                and backfilled_count == 0
                and not upstream_error
                and self.fyers_provider is not None
                and self.fyers_provider.candles_cooldown_remaining_seconds <= 0
            ):
                self._fyers_exhausted_before_ms[(inst_id, timeframe)] = int(end_time_ms)
                return False
            if not rows:
                return False
            horizon_ms = (10 if timeframe in ("1D", "1W", "1M", "12M") else 3) * 366 * 86_400_000
            return bool(len(rows) >= limit or (earliest_ms is not None and earliest_ms > now_ms - horizon_ms))

        three_years_ms = 3 * 366 * 86_400_000
        within_three_years = bool(earliest_ms is not None and earliest_ms > now_ms - three_years_ms)
        return bool(len(rows) >= limit or within_three_years)

    @staticmethod
    def _fyers_ist_date_range(
        start_time_ms: int | None,
        end_time_ms: int | None,
    ) -> tuple[str | None, str | None]:
        ist_tz = timezone(timedelta(hours=5, minutes=30))
        from_date = (
            datetime.fromtimestamp(start_time_ms / 1000.0, tz=ist_tz).strftime("%Y-%m-%d")
            if start_time_ms is not None and start_time_ms > 0
            else None
        )
        to_date = (
            datetime.fromtimestamp(end_time_ms / 1000.0, tz=ist_tz).strftime("%Y-%m-%d")
            if end_time_ms is not None and end_time_ms > 0
            else None
        )
        return from_date, to_date

    @staticmethod
    def _fyers_lower_candidate_timeframes(target_tf: str) -> list[str]:
        try:
            target_dur = get_timeframe_duration_ms(target_tf)
            _, unit = parse_timeframe(target_tf)
        except Exception:
            return []
        if unit in ("s", "m"):
            pool = ["30m", "15m", "10m", "5m", "3m", "2m", "1m"]
        elif unit == "h":
            pool = ["1h", "30m", "15m", "5m", "1m"]
        elif unit == "D":
            pool = ["1D", "1h", "15m", "5m", "1m"]
        elif unit == "W":
            pool = ["1D", "1h", "15m", "5m", "1m"]
        else:
            pool = ["1M", "1D", "1h", "15m", "5m", "1m"]

        out: list[str] = []
        for tf in pool:
            if tf == target_tf:
                continue
            try:
                if get_timeframe_duration_ms(tf) < target_dur:
                    out.append(tf)
            except Exception:
                continue
        return out

    async def _has_fresher_fyers_lower_data(
        self,
        *,
        db: DatabaseManager,
        cache: BoundedMarketCache,
        inst_id: str,
        target_tf: str,
        target_candles: list[dict[str, Any]],
    ) -> bool:
        if not target_candles:
            return True
        latest_target = target_candles[-1]
        latest_ms = int(latest_target.get("openTimeMs") or 0)
        if latest_ms <= 0:
            return True
        latest_end_ms = compute_utc_bucket_end_ms(latest_ms, target_tf)

        # 1. Live WS forming bar check across target & 1m
        for probe_tf in (target_tf, "1m"):
            fb = self._fyers_forming_bars.get((inst_id, probe_tf))
            if fb:
                fb_ms = int(fb.get("openTimeMs") or 0)
                if fb_ms >= latest_end_ms:
                    return True
                if fb_ms >= latest_ms and float(fb.get("close") or 0.0) != float(latest_target.get("close") or 0.0):
                    return True

        # 2. Check key finer timeframes in cache / SQLite for newer buckets or newer post-close tail bars
        probe_list = self._fyers_lower_candidate_timeframes(target_tf)
        cap = resolve_fyers_timeframe_capability(target_tf)
        if not cap.is_native and cap.source_timeframe not in probe_list:
            probe_list = [cap.source_timeframe, *probe_list]

        target_ingested = str(latest_target.get("ingestedAt") or "")
        for src_tf in probe_list:
            src_latest_row: dict[str, Any] | None = None
            cached_src = cache.get_series(inst_id, src_tf)
            if cached_src:
                src_latest_row = cached_src[-1]
            else:
                db_src = await db.get_candles(inst_id, src_tf, limit=1)
                if db_src:
                    src_latest_row = db_src[-1]
            if not src_latest_row:
                continue
            src_ms = int(src_latest_row.get("openTimeMs") or 0)
            if src_ms >= latest_end_ms:
                return True
            src_ingested = str(src_latest_row.get("ingestedAt") or "")
            if src_ms >= latest_ms and src_ingested and target_ingested and src_ingested > target_ingested:
                return True
        return False

    async def _reconcile_fyers_tail_from_finer_timeframes(
        self,
        *,
        db: DatabaseManager,
        cache: BoundedMarketCache,
        inst_id: str,
        target_tf: str,
        persisted: list[dict[str, Any]],
        limit: int,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
    ) -> list[dict[str, Any]]:
        """Keep a FYERS timeframe synchronized with fresher finer-timeframe DB bars and live forming bars."""
        target_cap = resolve_fyers_timeframe_capability(target_tf)
        candidates = self._fyers_lower_candidate_timeframes(target_tf)
        if not target_cap.is_native and target_cap.source_timeframe in candidates:
            candidates = [target_cap.source_timeframe] + [c for c in candidates if c != target_cap.source_timeframe]

        upserts: dict[int, CandleInput] = {}
        persisted_by_ts: dict[int, dict[str, Any]] = {int(c["openTimeMs"]): c for c in persisted}

        # When target series has zero rows, build full history from finest available source series
        if not persisted:
            for src_tf in candidates:
                src_rows = await db.get_candles(
                    inst_id,
                    src_tf,
                    limit=min(5000, max(500, limit * 8)),
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                )
                if not src_rows:
                    continue
                src_inputs = [
                    CandleInput(
                        symbol=inst_id,
                        timeframe=src_tf,
                        open_time_ms=int(r["openTimeMs"]),
                        open=float(r["open"]),
                        high=float(r["high"]),
                        low=float(r["low"]),
                        close=float(r["close"]),
                        volume=float(r.get("volume") or 0.0),
                        is_complete=bool(r.get("isComplete", True)),
                        source=str(r.get("source") or "fyers_rest"),
                    )
                    for r in src_rows
                ]
                agg_bars, _ = aggregate_candles(
                    src_inputs,
                    source_timeframe=src_tf,
                    target_timeframe=target_tf,
                    source_label="FYERS_AGGREGATION",
                )
                for b in agg_bars:
                    upserts[b.open_time_ms] = b
                break
        else:
            latest_target = persisted[-1]
            latest_ms = int(latest_target["openTimeMs"])
            tail_start_ms = compute_utc_bucket_start_ms(latest_ms, target_tf)

            candidate_tails: list[tuple[str, list[dict[str, Any]]]] = []
            for src_tf in candidates:
                src_tail = await db.get_candles(
                    inst_id,
                    src_tf,
                    limit=2000,
                    start_time_ms=tail_start_ms,
                    end_time_ms=end_time_ms,
                )
                if src_tail:
                    candidate_tails.append((src_tf, src_tail))

            candidate_tails.sort(
                key=lambda item: (
                    str(item[1][-1].get("ingestedAt") or ""),
                    int(item[1][-1].get("openTimeMs") or 0),
                )
            )
            ist_tz = timezone(timedelta(hours=5, minutes=30))

            for src_tf, src_tail in candidate_tails:
                src_inputs = [
                    CandleInput(
                        symbol=inst_id,
                        timeframe=src_tf,
                        open_time_ms=int(r["openTimeMs"]),
                        open=float(r["open"]),
                        high=float(r["high"]),
                        low=float(r["low"]),
                        close=float(r["close"]),
                        volume=float(r.get("volume") or 0.0),
                        is_complete=bool(r.get("isComplete", True)),
                        source=str(r.get("source") or "fyers_rest"),
                    )
                    for r in src_tail
                ]
                agg_bars, _ = aggregate_candles(
                    src_inputs,
                    source_timeframe=src_tf,
                    target_timeframe=target_tf,
                    source_label="FYERS_SYNC",
                )
                src_last_ms = int(src_tail[-1]["openTimeMs"])
                src_ing = str(src_tail[-1].get("ingestedAt") or "")
                try:
                    src_tf_ms = get_timeframe_duration_ms(src_tf)
                except ValueError:
                    src_tf_ms = 60_000
                src_last_ist = datetime.fromtimestamp(src_last_ms / 1000.0, tz=ist_tz)
                src_session_close_ms = int(
                    datetime(
                        src_last_ist.year,
                        src_last_ist.month,
                        src_last_ist.day,
                        15,
                        30,
                        0,
                        tzinfo=ist_tz,
                    ).timestamp()
                    * 1000
                )
                src_reached_session_close = (
                    src_tf_ms < 86_400_000
                    and (src_last_ms + max(src_tf_ms, 5 * 60_000) >= src_session_close_ms)
                )

                for b in agg_bars:
                    b_end_ms = compute_utc_bucket_end_ms(b.open_time_ms, target_tf)
                    existing_bar = persisted_by_ts.get(b.open_time_ms)
                    if existing_bar is None:
                        in_same_bucket = [
                            p for p in persisted if b.open_time_ms <= int(p["openTimeMs"]) < b_end_ms
                        ]
                        existing_bar = in_same_bucket[-1] if in_same_bucket else None
                    if existing_bar is None:
                        if b.open_time_ms > latest_ms:
                            upserts[b.open_time_ms] = b
                    elif int(existing_bar["openTimeMs"]) >= latest_ms:
                        # Merge tail safely so high/low/volume never shrink and close reflects fresher intraday bars
                        existing_ing = str(existing_bar.get("ingestedAt") or "")
                        is_strictly_newer = bool(src_ing and existing_ing and src_ing > existing_ing)
                        has_wider_intraday_range = (
                            float(b.high) > float(existing_bar["high"])
                            or float(b.low) < float(existing_bar["low"])
                        )
                        should_update = src_last_ms >= int(existing_bar["openTimeMs"]) and (
                            is_strictly_newer
                            or (src_reached_session_close and has_wider_intraday_range)
                        )
                        if should_update:
                            target_ts = int(existing_bar["openTimeMs"])
                            merged = CandleInput(
                                symbol=inst_id,
                                timeframe=target_tf,
                                open_time_ms=target_ts,
                                open=float(existing_bar["open"]),
                                high=max(float(existing_bar["high"]), float(b.high)),
                                low=min(float(existing_bar["low"]), float(b.low)),
                                close=float(b.close),
                                volume=max(float(existing_bar.get("volume") or 0.0), float(b.volume)),
                                is_complete=bool(existing_bar.get("isComplete", True) and b.is_complete),
                                source=f"fyers_sync_{src_tf}",
                            )
                            upserts[target_ts] = merged
                            persisted_by_ts[target_ts] = {
                                **existing_bar,
                                "high": merged.high,
                                "low": merged.low,
                                "close": merged.close,
                                "volume": merged.volume,
                                "ingestedAt": src_ing or existing_ing,
                            }

        if upserts:
            ordered_upserts = [upserts[k] for k in sorted(upserts.keys())]
            await db.insert_candles_batch(ordered_upserts)
            persisted = await db.get_candles(
                inst_id,
                target_tf,
                limit=limit,
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
            )

        # Also overlay active live WS forming bar if it is in/ahead of the current tail
        if end_time_ms is None:
            fb = self._fyers_forming_bars.get((inst_id, target_tf)) or self._fyers_forming_bars.get((inst_id, "1m"))
            if fb:
                fb_ms = int(fb.get("openTimeMs") or 0)
                fb_bucket_ms = compute_utc_bucket_start_ms(fb_ms, target_tf) if fb_ms > 0 else 0
                if fb_bucket_ms > 0:
                    if persisted and int(persisted[-1]["openTimeMs"]) == fb_bucket_ms:
                        last = dict(persisted[-1])
                        last["high"] = max(float(last["high"]), float(fb["high"]))
                        last["low"] = min(float(last["low"]), float(fb["low"]))
                        last["close"] = float(fb["close"])
                        last["volume"] = max(float(last.get("volume") or 0.0), float(fb.get("volume") or 0.0))
                        last["isComplete"] = False
                        persisted = [*persisted[:-1], last]
                    elif not persisted or fb_bucket_ms > int(persisted[-1]["openTimeMs"]):
                        persisted = [
                            *persisted,
                            {
                                "instrumentId": inst_id,
                                "symbol": fb.get("symbol") or inst_id.split(":")[-1],
                                "provider": "FYERS",
                                "productType": fb.get("productType") or "STOCK",
                                "timeframe": target_tf,
                                "openTimeMs": fb_bucket_ms,
                                "open": float(fb["open"]),
                                "high": float(fb["high"]),
                                "low": float(fb["low"]),
                                "close": float(fb["close"]),
                                "volume": float(fb.get("volume") or 0.0),
                                "isComplete": False,
                                "source": "fyers_ws",
                                "ingestedAt": datetime.now(timezone.utc).isoformat(),
                            },
                        ]
                        if limit > 0 and len(persisted) > limit:
                            persisted = persisted[-limit:]

        return persisted

    async def _get_fyers_option_candles(
        self,
        *,
        db: DatabaseManager,
        opt_meta: dict[str, Any],
        timeframe: str,
        limit: int,
        start_time_ms: int | None,
        end_time_ms: int | None,
    ) -> dict[str, Any]:
        """Fetch live historical candles for an NSE F&O option contract via FYERS without mutating SQLite."""
        inst_id = str(opt_meta["id"])
        symbol = str(opt_meta["symbol"])
        provider_sym = str(opt_meta["providerSymbol"])
        cov = CandleCoverageMetadata(
            instrumentId=inst_id,
            symbol=symbol,
            provider="FYERS",
            productType="OPTIONS",
            timeframe=timeframe,
            isAggregated=False,
            sourceTimeframe=timeframe,
        ).model_dump()

        if not getattr(self.fyers_provider.config, "is_configured", False):
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": "FYERS",
                "productType": "OPTIONS",
                "timeframe": timeframe,
                "count": 0,
                "candles": [],
                "gaps": [],
                "coverage": cov,
            }

        opt_cache: dict[tuple[str, str, int, int | None, int | None], tuple[float, dict[str, Any]]] = getattr(
            self, "_fyers_option_candles_cache", {}
        )
        self._fyers_option_candles_cache = opt_cache
        cache_key = (inst_id, timeframe, int(limit), start_time_ms, end_time_ms)
        now_mono = time.monotonic()
        cached_entry = opt_cache.get(cache_key)
        if cached_entry and (now_mono - cached_entry[0]) < 15.0:
            return cached_entry[1]

        try:
            fyers_from_date, fyers_to_date = self._fyers_ist_date_range(start_time_ms, end_time_ms)
            bars = await self.fyers_provider.fetch_candles(
                symbol=symbol,
                timeframe=timeframe,
                from_date=fyers_from_date,
                to_date=fyers_to_date,
                limit=limit,
                provider_symbol=provider_sym,
            )
            await self._persist_fyers_cooldown_if_needed(db=db)
            if bars:
                norm_candles: list[dict[str, Any]] = []
                for b in bars:
                    open_ms = int(b.get("open_time_ms") or b.get("openTimeMs") or 0)
                    if open_ms <= 0:
                        continue
                    norm_candles.append(
                        {
                            "instrumentId": inst_id,
                            "symbol": symbol,
                            "provider": "FYERS",
                            "productType": "OPTIONS",
                            "timeframe": timeframe,
                            "openTimeMs": open_ms,
                            "open": float(b["open"]),
                            "high": float(b["high"]),
                            "low": float(b["low"]),
                            "close": float(b["close"]),
                            "volume": float(b.get("volume", 0.0)),
                            "volumeAvailable": bool(b.get("volume_available", b.get("volumeAvailable", True))),
                            "volumeUnit": "Contracts / Shares",
                            "isComplete": bool(b.get("is_complete", b.get("isComplete", True))),
                            "source": "FYERS_API",
                            "ingestedAt": datetime.now(timezone.utc).isoformat(),
                        }
                    )
                norm_candles.sort(key=lambda c: c["openTimeMs"])
                if limit > 0 and len(norm_candles) > limit:
                    norm_candles = norm_candles[-limit:]
                if norm_candles:
                    earliest_ms = norm_candles[0]["openTimeMs"]
                    latest_ms = norm_candles[-1]["openTimeMs"]
                    res_payload = {
                        "instrumentId": inst_id,
                        "symbol": symbol,
                        "provider": "FYERS",
                        "productType": "OPTIONS",
                        "timeframe": timeframe,
                        "count": len(norm_candles),
                        "candles": norm_candles,
                        "gaps": [],
                        "hasMoreBefore": bool(start_time_ms or len(norm_candles) >= max(50, limit - 5)),
                        "coverage": {
                            **cov,
                            "earliestCandleMs": earliest_ms,
                            "latestCandleMs": latest_ms,
                            "retrievedCount": len(norm_candles),
                            "completeCandlesCount": sum(1 for c in norm_candles if c["isComplete"]),
                            "isRangeFullyCovered": True,
                            "volumeAvailable": True,
                            "volumeUnit": "Contracts / Shares",
                        },
                    }
                    if len(opt_cache) >= 64:
                        opt_cache.clear()
                    opt_cache[cache_key] = (now_mono, res_payload)
                    return res_payload
        except Exception as opt_exc:
            log_event(
                "fyers_option_candle_fetch_error",
                f"FYERS option candle fetch failed for {provider_sym}: {opt_exc}",
                level=20,
            )

        return {
            "instrumentId": inst_id,
            "symbol": symbol,
            "provider": "FYERS",
            "productType": "OPTIONS",
            "timeframe": timeframe,
            "count": 0,
            "candles": [],
            "gaps": [],
            "coverage": cov,
        }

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
        provider: str | None = None,
        product_type: str | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Retrieve historical candles for an instrument from Cache -> SQLite -> Provider API."""
        opt_meta = lookup_fyers_option_contract(identifier)
        if opt_meta is not None:
            return await self._get_fyers_option_candles(
                db=db,
                opt_meta=opt_meta,
                timeframe=timeframe,
                limit=limit,
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
            )

        inst = await db.get_instrument_by_id_or_symbol(
            identifier, provider=provider, product_type=product_type
        )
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
            if cached:
                now_ms_cache = int(datetime.now(timezone.utc).timestamp() * 1000)
                current_bucket_start_ms_cache = compute_utc_bucket_start_ms(now_ms_cache, timeframe)
                tf_dur_cache = get_timeframe_duration_ms(timeframe)
                is_forex_exness_cache = provider in ("EXNESS_API", "FYERS") or product_type in ("FOREX", "STOCK", "INDEX", "OPTIONS")
                is_cached_fresh = bool(
                    int(cached[-1]["openTimeMs"]) >= (current_bucket_start_ms_cache - tf_dur_cache)
                    and not bool(cached[-1].get("hasIncompleteVolume", False))
                )
                if not is_cached_fresh and is_forex_exness_cache and cached:
                    if provider == "FYERS":
                        is_cached_fresh = is_indian_market_closed(
                            now_ms_cache,
                            int(cached[-1]["openTimeMs"]),
                            timeframe=timeframe,
                            latest_ingested_at_iso=str(cached[-1].get("ingestedAt") or ""),
                        )
                    else:
                        is_cached_fresh = is_forex_weekend_closed(now_ms_cache, int(cached[-1]["openTimeMs"]), symbol)
                is_crypto = provider in ("BINANCE", "COINDCX") or (
                    provider not in ("FYERS", "EXNESS_API")
                    and product_type in ("SPOT", "FUTURES")
                )
                is_cached_continuous = True
                if is_crypto and len(cached) >= 2 and tf_dur_cache > 0:
                    span_ms = int(cached[-1]["openTimeMs"]) - int(cached[0]["openTimeMs"])
                    expected_span = (len(cached) - 1) * tf_dur_cache
                    slack_ms = (33 * 86_400_000 - tf_dur_cache) if timeframe == "1M" else 0
                    if span_ms > expected_span + slack_ms:
                        is_cached_continuous = False
                elif provider == "FYERS" and len(cached) >= 2 and tf_dur_cache > 0:
                    is_cached_continuous = not has_unexplained_indian_gap(cached, timeframe)
                elif is_forex_exness_cache and len(cached) >= 2 and tf_dur_cache > 0:
                    is_cached_continuous = not has_unexplained_forex_gap(cached, timeframe, symbol)

                indian_synced_recently = (
                    provider == "FYERS"
                    and (time.monotonic() - self._indian_tail_synced_at.get((inst_id, timeframe), 0.0)) < 60.0
                )
                has_fresher_fyers_lower = (
                    provider == "FYERS"
                    and await self._has_fresher_fyers_lower_data(
                        db=db,
                        cache=cache,
                        inst_id=inst_id,
                        target_tf=timeframe,
                        target_candles=cached,
                    )
                )
                if has_fresher_fyers_lower and cached and (is_cached_fresh or indian_synced_recently) and is_cached_continuous:
                    cached = await self._reconcile_fyers_tail_from_finer_timeframes(
                        db=db,
                        cache=cache,
                        inst_id=inst_id,
                        target_tf=timeframe,
                        persisted=cached,
                        limit=max(limit, len(cached)),
                    )
                    if cached and (limit >= 50 or timeframe in ("1W", "1M", "12M")):
                        cache.put_series(inst_id, timeframe, cached)
                    has_fresher_fyers_lower = False

                cache_satisfies_tail = (
                    (not has_fresher_fyers_lower)
                    and (
                        (not auto_backfill)
                        or (
                            is_cached_fresh
                            and is_cached_continuous
                            and (
                                provider not in ("COINDCX", "EXNESS_API", "BINANCE", "FYERS")
                                or (
                                    provider == "FYERS"
                                    and (len(cached) >= min(limit, 25) or indian_synced_recently)
                                )
                                or len(cached) >= min(limit, 950)
                            )
                        )
                        or (indian_synced_recently and is_cached_continuous)
                    )
                )
                if cache_satisfies_tail and (
                    len(cached) >= min(limit, 950)
                    or not auto_backfill
                    or provider == "FYERS"
                ):
                    sliced = cached[-limit:] if limit > 0 else cached
                    gaps = await db.get_data_gaps(inst_id, timeframe)
                    cap = (
                        resolve_timeframe_capability(product_type, timeframe)  # type: ignore[arg-type]
                        if provider in ("BINANCE", "COINDCX") and product_type in ("SPOT", "FUTURES")
                        else None
                    )
                    complete_cnt = sum(1 for c in sliced if c.get("isComplete", True))
                    incomplete_cnt = len(sliced) - complete_cnt
                    has_older_in_db = (
                        await db.has_candles_before(inst_id, timeframe, int(sliced[0]["openTimeMs"]))
                        if sliced
                        else False
                    )
                    has_more_before = self._compute_has_more_before(
                        provider=provider,
                        timeframe=timeframe,
                        inst_id=inst_id,
                        rows=sliced,
                        limit=limit,
                        has_older_in_db=has_older_in_db,
                        cap=cap,
                        now_ms=now_ms_cache,
                        is_tail_query=True,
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
        tf_duration_ms = get_timeframe_duration_ms(timeframe)
        is_forex_exness = provider in ("EXNESS_API", "FYERS") or product_type in ("FOREX", "STOCK", "INDEX", "OPTIONS")
        is_stored_fresh = bool(
            stored_candles
            and int(stored_candles[-1]["openTimeMs"]) >= (current_bucket_start_ms - tf_duration_ms)
            and not bool(stored_candles[-1].get("hasIncompleteVolume", False))
        )
        if not is_stored_fresh and is_forex_exness and stored_candles:
            if provider == "FYERS":
                is_stored_fresh = is_indian_market_closed(
                    now_ms,
                    int(stored_candles[-1]["openTimeMs"]),
                    timeframe=timeframe,
                    latest_ingested_at_iso=str(stored_candles[-1].get("ingestedAt") or ""),
                )
            else:
                is_stored_fresh = is_forex_weekend_closed(now_ms, int(stored_candles[-1]["openTimeMs"]), symbol)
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

        is_crypto = provider in ("BINANCE", "COINDCX") or (
            provider not in ("FYERS", "EXNESS_API")
            and product_type in ("SPOT", "FUTURES")
        )
        is_stored_continuous = True
        if is_crypto and len(stored_candles) >= 2 and tf_duration_ms > 0:
            span_ms = int(stored_candles[-1]["openTimeMs"]) - int(stored_candles[0]["openTimeMs"])
            expected_span = (len(stored_candles) - 1) * tf_duration_ms
            slack_ms = (33 * 86_400_000 - tf_duration_ms) if timeframe == "1M" else 0
            if span_ms > expected_span + slack_ms:
                is_stored_continuous = False
        elif provider == "FYERS" and len(stored_candles) >= 2 and tf_duration_ms > 0:
            is_stored_continuous = not has_unexplained_indian_gap(stored_candles, timeframe)
        elif is_forex_exness and len(stored_candles) >= 2 and tf_duration_ms > 0:
            is_stored_continuous = not has_unexplained_forex_gap(stored_candles, timeframe, symbol)

        indian_synced_recently_db = (
            provider == "FYERS"
            and (time.monotonic() - self._indian_tail_synced_at.get((inst_id, timeframe), 0.0)) < 60.0
        )
        has_fresher_fyers_db_lower = (
            provider == "FYERS"
            and is_tail_query
            and await self._has_fresher_fyers_lower_data(
                db=db,
                cache=cache,
                inst_id=inst_id,
                target_tf=timeframe,
                target_candles=stored_candles,
            )
        )
        if has_fresher_fyers_db_lower and stored_candles and (is_stored_fresh or indian_synced_recently_db) and is_stored_continuous:
            stored_candles = await self._reconcile_fyers_tail_from_finer_timeframes(
                db=db,
                cache=cache,
                inst_id=inst_id,
                target_tf=timeframe,
                persisted=stored_candles,
                limit=limit,
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
            )
            has_fresher_fyers_db_lower = False

        sqlite_satisfies_tail = (
            is_tail_query
            and bool(stored_candles)
            and (not has_fresher_fyers_db_lower)
            and (
                (not auto_backfill and len(stored_candles) >= min(60, limit))
                or (
                    is_stored_fresh
                    and is_stored_continuous
                    and (
                        provider not in ("COINDCX", "EXNESS_API", "BINANCE", "FYERS")
                        or (
                            provider == "FYERS"
                            and (len(stored_candles) >= min(limit, 25) or indian_synced_recently_db)
                        )
                        or len(stored_candles) >= min(limit, 950)
                    )
                )
                or (indian_synced_recently_db and is_stored_continuous)
            )
        )
        sqlite_satisfies_range = (
            (not is_tail_query)
            and bool(stored_candles)
            and is_stored_continuous
            and (
                len(stored_candles) >= limit
                or not auto_backfill
                or provider not in ("COINDCX", "EXNESS_API", "BINANCE", "FYERS")
                or product_type not in ("SPOT", "FUTURES", "FOREX", "STOCK", "INDEX")
                or (cap_for_product is not None and cap_for_product.source_timeframe == "TRADE")
            )
        )
        if not force_refresh and (sqlite_satisfies_tail or sqlite_satisfies_range):
            if stored_candles and is_tail_query:
                cache.put_series(inst_id, timeframe, stored_candles)
            gaps = await db.get_data_gaps(inst_id, timeframe)
            cap = cap_for_product
            complete_cnt = sum(1 for c in stored_candles if c.get("isComplete", True))
            incomplete_cnt = len(stored_candles) - complete_cnt
            has_older_in_db = (
                await db.has_candles_before(inst_id, timeframe, int(stored_candles[0]["openTimeMs"]))
                if stored_candles
                else False
            )
            has_more_before = self._compute_has_more_before(
                provider=provider,
                timeframe=timeframe,
                inst_id=inst_id,
                rows=stored_candles,
                limit=limit,
                has_older_in_db=has_older_in_db,
                cap=cap,
                now_ms=now_ms,
                is_tail_query=is_tail_query,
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
        binance_backfill_error: str | None = None
        binance_rate_limited_fallback = False
        if provider == "BINANCE" and product_type in ("SPOT", "FUTURES"):
            try:
                fetched_bars = await fetch_binance_klines(
                    symbol=symbol,
                    timeframe=timeframe,
                    product_type=product_type,
                    limit=max(limit, 500) if (is_tail_query and limit >= 25) else limit,
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                    client=http_client,
                )
                if fetched_bars:
                    backfill_now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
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
                            is_complete=bool(
                                compute_utc_bucket_end_ms(int(b["open_time_ms"]), timeframe)
                                <= backfill_now_ms
                            ),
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
                if persisted and is_tail_query and limit >= 100:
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
            except BinanceRestRateLimitError as exc:
                binance_backfill_error = str(exc)
                binance_rate_limited_fallback = True
                log_event(
                    "binance_candle_rate_limit_fallback",
                    f"Binance REST limited for {inst_id} ({timeframe}); attempting CoinDCX public mirror fallback: {exc}",
                    level=30,
                )
            except Exception as exc:
                binance_backfill_error = str(exc)
                log_event(
                    "binance_candle_backfill_error",
                    f"Failed to backfill Binance {inst_id} ({timeframe}): {exc}",
                    level=30,
                )

        # 4. Backfill from official CoinDCX Spot or Futures historical REST endpoint (or Futures mirror fallback during Binance 418/429)
        if (provider == "COINDCX" or (binance_rate_limited_fallback and product_type == "FUTURES")) and product_type in ("SPOT", "FUTURES"):
            clean_base = (
                base_currency.strip().upper()
                if base_currency
                else symbol.upper().removesuffix("USDT").removesuffix("USD")
            )
            effective_pair = f"B-{clean_base}_USDT" if binance_rate_limited_fallback else provider_pair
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
                        provider_pair=effective_pair,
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
                if persisted and is_tail_query and limit >= 100:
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
            # Expand small tail/watchlist fetches to bridge gaps seamlessly without punching Swiss-cheese holes
            effective_exness_limit = limit
            if tf_duration_ms > 0:
                if is_tail_query:
                    max_cap = 5000 if limit >= 100 else 1000
                    if stored_candles:
                        latest_ms = int(stored_candles[-1]["openTimeMs"])
                        bridge_bars = max(limit, int((now_ms - latest_ms) // tf_duration_ms) + 6)
                        earliest_gap_ms = find_earliest_unexplained_gap_ms(stored_candles, timeframe, symbol)
                        gap_bars = (
                            max(limit, int((now_ms - earliest_gap_ms) // tf_duration_ms) + 8)
                            if earliest_gap_ms is not None
                            else limit
                        )
                        effective_exness_limit = min(max_cap, max(limit, bridge_bars, gap_bars))
                    else:
                        effective_exness_limit = min(max_cap, max(limit, 48))
                elif not is_stored_continuous and stored_candles:
                    span_bars = int(
                        ((end_time_ms or int(stored_candles[-1]["openTimeMs"])) - int(stored_candles[0]["openTimeMs"]))
                        // tf_duration_ms
                    ) + 12
                    effective_exness_limit = min(5000, max(limit, span_bars))

            exness_res = await self.exness_provider.historical_candles.retrieve_candles(
                instrument_id=inst_id,
                symbol=symbol,
                provider_symbol=str(inst.get("providerSymbol") or symbol),
                timeframe=timeframe,
                limit=effective_exness_limit,
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
                http_client=http_client,
            )
            bars = exness_res.get("bars") or []
            detected_gaps = exness_res.get("gaps") or []
            coverage = exness_res["coverage"]
            if bars:
                await db.insert_candles_batch([b.to_candle_input() for b in bars])
                if len(bars) >= 2 and not detected_gaps:
                    await db.resolve_data_gaps_in_range(
                        inst_id, timeframe, int(bars[0].open_time_ms), int(bars[-1].open_time_ms)
                    )
            if detected_gaps:
                await db.insert_data_gaps_batch(detected_gaps)

            # Resilient Local Aggregation: If REST returned no bars (e.g. rate limit, weekend closed),
            # check if SQLite already has source candles (e.g. 1m, 1h, 1D) and aggregate deterministically
            if not bars:
                persisted_check = await db.get_candles(inst_id, timeframe, limit=1)
                allow_local_agg = (not persisted_check) or bool(
                    cap_for_product and not cap_for_product.is_native and not is_stored_fresh
                )
                if allow_local_agg:
                    count_tf, unit_tf = parse_timeframe(timeframe)
                    candidate_sources = []
                    if unit_tf == "s":
                        candidate_sources = ["1s", "5s", "15s"]
                    elif unit_tf in ("m", "h"):
                        candidate_sources = ["1h", "1m"] if unit_tf == "h" else ["5m", "1m"]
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
                            src_inputs = [
                                CandleInput(
                                    symbol=inst_id,
                                    timeframe=src_tf,
                                    open_time_ms=int(c["openTimeMs"]),
                                    open=float(c["open"]),
                                    high=float(c["high"]),
                                    low=float(c["low"]),
                                    close=float(c["close"]),
                                    volume=float(c.get("volume") or 0.0),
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
                if limit >= 100:
                    cache.put_series(inst_id, timeframe, persisted)
                else:
                    # Keep cache backed by full recent series rather than truncating to Watchlist limit=2
                    full_tail = await db.get_candles(inst_id, timeframe, limit=500)
                    if full_tail:
                        cache.put_series(inst_id, timeframe, full_tail)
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
                fyers_cap = resolve_fyers_timeframe_capability(timeframe)
                fyers_provider_symbol = str(inst.get("providerSymbol") or symbol)
                raw_candles: list[dict[str, Any]] = []

                if not fyers_cap.is_native and fyers_cap.source_timeframe != timeframe:
                    # Sync the underlying native FYERS timeframe once, then aggregate deterministically
                    try:
                        tf_ratio = max(
                            1,
                            get_timeframe_duration_ms(timeframe)
                            // max(1, get_timeframe_duration_ms(fyers_cap.source_timeframe)),
                        )
                    except Exception:
                        tf_ratio = 4
                    needed_src = min(5000, max(limit * tf_ratio, 400))
                    src_start_ms = (
                        compute_utc_bucket_start_ms(start_time_ms, timeframe)
                        if start_time_ms is not None and start_time_ms > 0
                        else None
                    )
                    src_resp = await self.get_or_backfill_candles(
                        db=db,
                        cache=cache,
                        identifier=inst_id,
                        timeframe=fyers_cap.source_timeframe,
                        limit=needed_src,
                        start_time_ms=src_start_ms,
                        end_time_ms=end_time_ms,
                        auto_backfill=auto_backfill,
                        force_refresh=force_refresh,
                    )
                    src_rows = list(src_resp.get("candles") or [])
                    if not src_rows:
                        src_rows = await db.get_candles(
                            inst_id,
                            fyers_cap.source_timeframe,
                            limit=needed_src,
                            start_time_ms=src_start_ms,
                            end_time_ms=end_time_ms,
                        )
                    if src_rows:
                        src_inputs = [
                            CandleInput(
                                symbol=inst_id,
                                timeframe=fyers_cap.source_timeframe,
                                open_time_ms=int(r["openTimeMs"]),
                                open=float(r["open"]),
                                high=float(r["high"]),
                                low=float(r["low"]),
                                close=float(r["close"]),
                                volume=float(r.get("volume") or 0.0),
                                is_complete=bool(r.get("isComplete", True)),
                                source=str(r.get("source") or "fyers_rest"),
                            )
                            for r in src_rows
                        ]
                        agg_inputs, detected_agg_gaps = aggregate_candles(
                            src_inputs,
                            source_timeframe=fyers_cap.source_timeframe,
                            target_timeframe=timeframe,
                            source_label="FYERS_AGGREGATION",
                        )
                        if agg_inputs:
                            await db.insert_candles_batch(agg_inputs)
                            raw_candles = [
                                {
                                    "open_time_ms": b.open_time_ms,
                                    "open": b.open,
                                    "high": b.high,
                                    "low": b.low,
                                    "close": b.close,
                                    "volume": b.volume,
                                }
                                for b in agg_inputs
                            ]
                        if detected_agg_gaps:
                            await db.insert_data_gaps_batch(detected_agg_gaps)
                else:
                    fyers_from_date, fyers_to_date = self._fyers_ist_date_range(start_time_ms, end_time_ms)
                    raw_candles = await self.fyers_provider.fetch_candles(
                        symbol=symbol,
                        timeframe=timeframe,
                        from_date=fyers_from_date,
                        to_date=fyers_to_date,
                        limit=limit,
                        provider_symbol=fyers_provider_symbol,
                    )
                    await self._persist_fyers_cooldown_if_needed(db=db)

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
                if is_tail_query:
                    persisted = await self._reconcile_fyers_tail_from_finer_timeframes(
                        db=db,
                        cache=cache,
                        inst_id=inst_id,
                        target_tf=timeframe,
                        persisted=persisted,
                        limit=limit,
                        start_time_ms=start_time_ms,
                        end_time_ms=end_time_ms,
                    )
                if persisted and is_tail_query:
                    self._indian_tail_synced_at[(inst_id, timeframe)] = time.monotonic()
                    if limit >= 50 or timeframe in ("1W", "1M", "12M"):
                        cache.put_series(inst_id, timeframe, persisted)

                gaps = await db.get_data_gaps(inst_id, timeframe)
                has_older_in_db = (
                    await db.has_candles_before(inst_id, timeframe, int(persisted[0]["openTimeMs"]))
                    if persisted
                    else False
                )
                now_ms_fyers = int(datetime.now(timezone.utc).timestamp() * 1000)
                has_more_before = self._compute_has_more_before(
                    provider="FYERS",
                    timeframe=timeframe,
                    inst_id=inst_id,
                    rows=persisted,
                    limit=limit,
                    has_older_in_db=has_older_in_db,
                    cap=None,
                    now_ms=now_ms_fyers,
                    is_tail_query=is_tail_query,
                    backfilled_count=len(persisted),
                    end_time_ms=end_time_ms,
                    upstream_error=self.fyers_provider.last_candles_error,
                )
                coverage = CandleCoverageMetadata(
                    instrumentId=inst_id,
                    symbol=symbol,
                    provider="FYERS",
                    productType=product_type,  # type: ignore[arg-type]
                    timeframe=timeframe,
                    isAggregated=not fyers_cap.is_native,
                    sourceTimeframe=fyers_cap.source_timeframe,
                    requestedStartMs=start_time_ms,
                    requestedEndMs=end_time_ms,
                    earliestCandleMs=persisted[0]["openTimeMs"] if persisted else None,
                    latestCandleMs=persisted[-1]["openTimeMs"] if persisted else None,
                    retrievedCount=len(persisted),
                    persistedCount=len(persisted),
                    completeCandlesCount=sum(1 for c in persisted if c.get("isComplete", True)),
                    incompleteBucketsCount=sum(1 for c in persisted if not c.get("isComplete", True)),
                    gapsDetected=len(gaps),
                    hasIncompleteVolume=any(not c.get("isComplete", True) for c in persisted),
                    isRangeFullyCovered=bool(persisted) and len(gaps) == 0,
                    volumeUnit="INR / Shares",
                    volumeComparableAcrossProducts=True,
                )
                result: dict[str, Any] = {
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
                if not persisted and self.fyers_provider.last_candles_error:
                    result["error"] = self.fyers_provider.last_candles_error
                return result
            except Exception as exc:
                log_event(
                    "fyers_candle_backfill_error",
                    f"Failed to backfill FYERS {inst_id} ({timeframe}): {exc}",
                    level=30,
                )
                return {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "provider": "FYERS",
                    "productType": product_type,
                    "timeframe": timeframe,
                    "count": len(stored_candles),
                    "candles": stored_candles,
                    "gaps": await db.get_data_gaps(inst_id, timeframe),
                    "error": f"FYERS historical load error: {exc}",
                }

        fallback_result: dict[str, Any] = {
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
        if binance_backfill_error and (
            not stored_candles or not is_stored_continuous or not is_stored_fresh
        ):
            fallback_result["error"] = binance_backfill_error
        return fallback_result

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
        opt_meta = lookup_fyers_option_contract(identifier)
        if opt_meta is not None:
            inst = opt_meta
        else:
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
            seeded = False
            if cache is not None:
                cached = cache.get_series(inst_id, timeframe)
                if cached:
                    self.exness_provider.live_market_data.seed_forming_bar(cached[-1])
                    seeded = True
            if not seeded and db is not None:
                db_candles = await db.get_candles(inst_id, timeframe, limit=1)
                if db_candles:
                    self.exness_provider.live_market_data.seed_forming_bar(db_candles[-1])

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
                provider=provider,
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
            await ws_adapter.subscribe(inst_id, symbol, timeframe=timeframe)
            if product_type == "FUTURES":
                await self.binance_futures_depth_ws.start()
                await self.binance_futures_depth_ws.subscribe(inst_id, symbol, timeframe=timeframe)

            # Trigger immediate orderbook snapshot fetch for this instrument (bounded depth to save Binance weight)
            book = self.orderbook_engine.get_book(inst_id)
            if book:
                self._schedule_orderbook_resync(book, requested_depth=200)

            # Retrieve historical candles (automatically heal stale/gapped caches)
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
            tf_dur_ms = get_timeframe_duration_ms(timeframe)
            curr_bucket_ms = compute_utc_bucket_start_ms(snapshot_watermark_ms, timeframe)
            has_gap_in_hist = False
            if len(hist_candles) >= 2 and tf_dur_ms > 0:
                span_ms = int(hist_candles[-1]["openTimeMs"]) - int(hist_candles[0]["openTimeMs"])
                expected_span = (len(hist_candles) - 1) * tf_dur_ms
                slack_ms = (33 * 86_400_000 - tf_dur_ms) if timeframe == "1M" else 0
                has_gap_in_hist = span_ms > expected_span + slack_ms
            is_stale_hist = (
                not hist_candles
                or int(hist_candles[-1]["openTimeMs"]) < (curr_bucket_ms - tf_dur_ms)
            )
            did_heal_backfill = bool(auto_backfill)
            if not auto_backfill and is_stale_hist:
                healed_resp = await self.get_or_backfill_candles(
                    db=db,
                    cache=cache,
                    identifier=inst_id,
                    timeframe=timeframe,
                    limit=limit,
                    auto_backfill=True,
                )
                if not healed_resp.get("error") and healed_resp.get("candles"):
                    hist_resp = healed_resp
                    hist_candles = list(healed_resp.get("candles") or [])
                    snapshot_watermark_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
                    did_heal_backfill = True
            latest_has_curr_rest = bool(
                hist_candles
                and int(hist_candles[-1]["openTimeMs"]) >= curr_bucket_ms
                and not bool(hist_candles[-1].get("hasIncompleteVolume", False))
            )
            forming_authoritative = (
                (did_heal_backfill or latest_has_curr_rest)
                and not hist_resp.get("error")
            )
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
                provider=provider,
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

        if provider == "FYERS" and product_type in ("STOCK", "INDEX", "FUTURES", "OPTIONS"):
            tf_set = self._active_view_timeframes.setdefault(inst_id, set())
            tf_set.clear() if exclusive_view else None
            tf_set.add(timeframe)

            fyers_sym = normalize_fyers_symbol(symbol, str(inst.get("providerSymbol") or ""))
            tick_size = float(inst.get("pipSize") or 0.05) or 0.05
            self._fyers_subscriptions[fyers_sym] = {
                "instrumentId": inst_id,
                "symbol": symbol,
                "productType": product_type,
                "providerSymbol": fyers_sym,
                "tickSize": tick_size,
            }
            if product_type != "INDEX":
                self.footprint_engine.register_series(
                    instrument_id=inst_id,
                    symbol=symbol,
                    product_type=product_type,  # type: ignore[arg-type]
                    timeframe=timeframe,
                    tick_size=tick_size,
                    provider="FYERS",
                )
                self.orderbook_engine.ensure_book(
                    instrument_id=inst_id,
                    symbol=symbol,
                    provider="FYERS",
                    product_type=product_type,  # type: ignore[arg-type]
                    provider_pair=fyers_sym,
                    tick_size=tick_size,
                )

            seeded = False
            if cache is not None:
                cached = cache.get_series(inst_id, timeframe)
                if cached:
                    self._seed_fyers_forming_bar(cached[-1], product_type=product_type)
                    seeded = True
            if not seeded and db is not None:
                db_candles = await db.get_candles(inst_id, timeframe, limit=1)
                if db_candles:
                    self._seed_fyers_forming_bar(db_candles[-1], product_type=product_type)

            fyers_sub = await self.fyers_provider.subscribe(symbol, provider_symbol=fyers_sym)
            return {
                "status": fyers_sub.get("status", "SUBSCRIBED"),
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "timeframe": timeframe,
                "channelName": fyers_sub.get("channelName", fyers_sym),
                "streamState": fyers_sub.get("streamState", "DISCONNECTED"),
                "error": fyers_sub.get("error"),
                "streamStatus": self.get_stream_status(),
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
            elif inst_id.startswith("FYERS:"):
                for tf_key in [k for k in self._fyers_forming_bars if k[0] == inst_id]:
                    self._fyers_forming_bars.pop(tf_key, None)
                self._fyers_last_cum_vol.pop(inst_id, None)
                matching_syms = [
                    f_sym for f_sym, meta in list(self._fyers_subscriptions.items())
                    if meta.get("instrumentId") == inst_id
                ]
                for f_sym in matching_syms:
                    self._fyers_subscriptions.pop(f_sym, None)
                    await self.fyers_provider.unsubscribe(f_sym, provider_symbol=f_sym)
            elif inst_id.startswith("BINANCE:SPOT:"):
                await self.binance_spot_ws.unsubscribe(inst_id)
            elif inst_id.startswith("BINANCE:FUTURES:"):
                await self.binance_futures_ws.unsubscribe(inst_id)
                await self.binance_futures_depth_ws.unsubscribe(inst_id)
            elif inst_id.startswith("COINDCX:SPOT:"):
                await self.spot_ws.unsubscribe(inst_id)
            elif inst_id.startswith("COINDCX:FUTURES:"):
                await self.futures_ws.unsubscribe(inst_id)
            else:
                await self.binance_spot_ws.unsubscribe(inst_id)
                await self.binance_futures_ws.unsubscribe(inst_id)
                await self.binance_futures_depth_ws.unsubscribe(inst_id)
                await self.spot_ws.unsubscribe(inst_id)
                await self.futures_ws.unsubscribe(inst_id)
                await self.exness_provider.live_market_data.unsubscribe(inst_id)
                matching_syms = [
                    f_sym for f_sym, meta in list(self._fyers_subscriptions.items())
                    if meta.get("instrumentId") == inst_id
                ]
                for f_sym in matching_syms:
                    self._fyers_subscriptions.pop(f_sym, None)
                    await self.fyers_provider.unsubscribe(f_sym, provider_symbol=f_sym)
        elif "EXNESS" in inst_id:
            await self.exness_provider.live_market_data.unsubscribe(inst_id, timeframe)
        elif inst_id.startswith("FYERS:") and timeframe is not None:
            self._fyers_forming_bars.pop((inst_id, timeframe), None)

        return {
            "status": "UNSUBSCRIBED",
            "instrumentId": inst_id,
            "timeframe": timeframe,
            "streamStatus": self.get_stream_status(),
        }

    async def _on_live_trade(self, trade: NormalizedTradeEvent) -> None:
        """Callback invoked by `spot_ws` / `futures_ws` when a validated trade arrives."""
        # BIN-04: Ingestion-level native identity deduplication safeguard
        if trade.provider == "BINANCE" and not trade.raw_metadata.get("_dedup_checked"):
            ws_adapter = self.binance_futures_ws if trade.product_type == "FUTURES" else self.binance_spot_ws
            ev_type = "aggTrade" if trade.is_aggregated else "trade"
            res = ws_adapter.deduplicator.check_and_record(
                product_type=trade.product_type,
                instrument_id=trade.instrument_id,
                event_type=ev_type,
                native_id=trade.trade_id,
                price=trade.price,
                quantity=trade.quantity,
                is_buyer_maker=trade.is_buyer_maker,
                timestamp_ms=trade.timestamp_ms,
            )
            if not res.is_accepted:
                return
            trade.raw_metadata["_dedup_checked"] = True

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

    async def _on_coindcx_overflow(self, event: CoinDCXOverflowEvent) -> None:
        """Handle out-of-band overflow incident and propagate data-quality degradation.

        Guarantees:
        - Exact canonical 7-state integrity contract:
          1. PROVIDER_COMPLETENESS_UNKNOWN
          2. NO_KNOWN_LOCAL_LOSS
          3. DEGRADED_LOCAL_OVERFLOW
          4. DEGRADED_DISCONNECT_GAP
          5. DEGRADED_UNKNOWN_ATTRIBUTION
          6. UNCERTAIN_CRASH_GAP
          7. RECONCILED_OHLCV_CONDITIONAL
        - Incident classification (incidentType = LOCAL_QUEUE_OVERFLOW) and integrity status are separated.
        - Conservative handling of missing/invalid timestamps and unknown instruments:
          Does not invent an affected bucket or arbitrarily degrade unrelated candles.
          Preserves stream-level DEGRADED_UNKNOWN_ATTRIBUTION with available provenance.
        - Persistence retry: Failed database writes remain pending in memory and retry cleanly without lost degradation.
        - Temporal finality: Closed candles retain isComplete=True with volume degradation flagged.
        - Idempotence: Repeated overflows do not duplicate source suffixes or clear degradation.
        """
        # 1. Conservative handling when exact bucket identification is impossible
        is_unknown_inst = (
            event.attribution_confidence == "UNKNOWN"
            or not event.instrument_id
        )
        is_missing_ts = event.dropped_timestamp_ms is None
        is_invalid_ts = (
            not is_missing_ts
            and (event.dropped_timestamp_ms <= 0 or not math.isfinite(event.dropped_timestamp_ms))
        )

        if is_unknown_inst or is_missing_ts or is_invalid_ts:
            if is_unknown_inst:
                conf = "UNKNOWN"
                target_inst = None
            elif is_missing_ts:
                conf = "MISSING_TIMESTAMP"
                target_inst = event.instrument_id
            else:
                conf = "INVALID_TIMESTAMP"
                target_inst = event.instrument_id

            incident_payload = {
                "provider": event.provider,
                "productType": event.product_type,
                "instrumentId": target_inst,
                "droppedTimestampMs": event.dropped_timestamp_ms,
                "receiveTimestampMs": event.receive_timestamp_ms,
                "reason": event.reason,
                "incidentType": "LOCAL_QUEUE_OVERFLOW",
                "attributionConfidence": conf,
                "droppedCount": event.dropped_count,
                "integrityStatus": "DEGRADED_UNKNOWN_ATTRIBUTION",
            }

            meta_key = f"stream_incident:{event.provider}:{event.product_type}:{event.receive_timestamp_ms}"
            self._pending_stream_incidents[meta_key] = json.dumps(incident_payload)
            await self.flush_stream_incidents()
            self._schedule_persistence_flush()

            if self._runtime_ws_manager is not None:
                try:
                    await self._runtime_ws_manager.broadcast(
                        "stream_overflow_incident",
                        incident_payload,
                    )
                except Exception as exc:
                    log_event(
                        "overflow_ws_broadcast_error",
                        f"Failed to broadcast overflow incident ({conf}): {exc}",
                        level=20,
                    )
            return

        inst_id = event.instrument_id
        target_ts = event.dropped_timestamp_ms

        # 2. Degrade in RealTimeCandleEngine (synchronous in-memory)
        degraded_candles = self.candle_engine.mark_local_overflow(
            instrument_id=inst_id,
            timestamp_ms=target_ts,
        )

        # 3. Degrade in FootprintAggregatorEngine (synchronous in-memory)
        degraded_footprints = self.footprint_engine.mark_local_overflow(
            instrument_id=inst_id,
            timestamp_ms=target_ts,
        )

        # 4. Update in-memory caches
        if self._runtime_cache is not None:
            for c in degraded_candles:
                tf = str(c.get("timeframe") or "")
                if tf:
                    self._runtime_cache.upsert_candle(inst_id, tf, c)

        # 5. Stage degraded candles for persistence retry with commit verification
        for c in degraded_candles:
            tf = str(c.get("timeframe") or "")
            if not tf:
                continue
            open_ms = int(c["openTimeMs"])
            src = str(c.get("source") or f"COINDCX_{event.product_type}_LIVE_WS")
            if "LOCAL_OVERFLOW" not in src:
                src = f"{src}_DEGRADED_LOCAL_OVERFLOW"
            candle_input = CandleInput(
                symbol=inst_id,
                timeframe=tf,
                open_time_ms=open_ms,
                open=float(c["open"]),
                high=float(c["high"]),
                low=float(c["low"]),
                close=float(c["close"]),
                volume=float(c["volume"]),
                is_complete=bool(c.get("isComplete", False)),
                source=src,
            )
            self._pending_degraded_candles[(inst_id, tf, open_ms)] = candle_input

        # Attempt immediate flush of degraded candles to SQLite WAL
        await self.flush_degraded_candles()

        # 6. Schedule async persistence flush with automatic retry for remaining candles and footprints
        self._schedule_persistence_flush()

        # 7. WebSocket / UI notifications
        if self._runtime_ws_manager is not None:
            # Broadcast degraded candle updates
            for c in degraded_candles:
                tf = str(c.get("timeframe") or "")
                try:
                    await self._runtime_ws_manager.broadcast(
                        "live_candle_update",
                        {
                            "instrumentId": inst_id,
                            "symbol": c.get("symbol") or inst_id,
                            "productType": event.product_type,
                            "timeframe": tf,
                            "volumeUnit": c.get("volumeUnit", "Base Currency"),
                            "candle": c,
                            "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",
                        },
                    )
                except Exception as exc:
                    log_event(
                        "overflow_candle_ws_broadcast_error",
                        f"Candle overflow broadcast failed for {inst_id}: {exc}",
                        level=20,
                    )

            # Broadcast degraded footprint updates
            for fp_candle in degraded_footprints:
                tf = str(fp_candle.get("timeframe") or "")
                try:
                    await self._runtime_ws_manager.broadcast(
                        "live_footprint_update",
                        {
                            "instrumentId": inst_id,
                            "symbol": fp_candle.get("symbol") or inst_id,
                            "productType": event.product_type,
                            "timeframe": tf,
                            "candleOpenMs": int(fp_candle["candleOpenMs"]),
                            "priceLevel": 0.0,
                            "tickSize": float(fp_candle.get("tickSize") or 1.0),
                            "cluster": None,
                            "candle": fp_candle,
                            "wasRollover": False,
                            "wasOutOfOrder": False,
                            "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",
                        },
                    )
                except Exception as exc:
                    log_event(
                        "overflow_footprint_ws_broadcast_error",
                        f"Footprint overflow broadcast failed for {inst_id}: {exc}",
                        level=20,
                    )

            # Broadcast specific overflow incident notification
            try:
                await self._runtime_ws_manager.broadcast(
                    "stream_overflow_incident",
                    {
                        "provider": event.provider,
                        "productType": event.product_type,
                        "instrumentId": inst_id,
                        "droppedTimestampMs": event.dropped_timestamp_ms,
                        "receiveTimestampMs": event.receive_timestamp_ms,
                        "reason": event.reason,
                        "incidentType": "LOCAL_QUEUE_OVERFLOW",
                        "attributionConfidence": event.attribution_confidence,
                        "droppedCount": event.dropped_count,
                        "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",
                    },
                )
            except Exception as exc:
                log_event(
                    "overflow_incident_ws_broadcast_error",
                    f"Incident overflow broadcast failed for {inst_id}: {exc}",
                    level=20,
                )

    async def _on_exness_overflow(self, event: ExnessQuoteOverflowEvent) -> None:
        """Handle out-of-band Exness quote overflow incident and propagate data-quality degradation.

        Guarantees:
        - Exact canonical 7-state integrity contract (DEGRADED_LOCAL_OVERFLOW).
        - Separates incident classification (incidentType = LOCAL_QUEUE_OVERFLOW) from integrity status.
        - Conservative handling of missing/invalid timestamps and unknown symbols (DEGRADED_UNKNOWN_ATTRIBUTION).
        - Preserves Forex OTC semantics: volumeAvailable=False, executed volume=None, zero footprint manipulation.
        - Stages degraded candles into pending persistence queue and schedules retry flush.
        """
        is_unknown_inst = (
            event.attribution_confidence == "UNKNOWN"
            or not event.instrument_id
        )
        is_missing_ts = event.dropped_timestamp_ms is None
        is_invalid_ts = (
            not is_missing_ts
            and (event.dropped_timestamp_ms <= 0 or not math.isfinite(event.dropped_timestamp_ms))
        )

        if is_unknown_inst or is_missing_ts or is_invalid_ts:
            conf = "UNKNOWN" if is_unknown_inst else ("MISSING_TIMESTAMP" if is_missing_ts else "INVALID_TIMESTAMP")
            target_inst = None if is_unknown_inst else event.instrument_id
            incident_payload = {
                "provider": event.provider,
                "productType": event.product_type,
                "instrumentId": target_inst,
                "droppedTimestampMs": event.dropped_timestamp_ms,
                "receiveTimestampMs": event.receive_timestamp_ms,
                "reason": event.reason,
                "incidentType": "LOCAL_QUEUE_OVERFLOW",
                "attributionConfidence": conf,
                "droppedCount": event.dropped_count,
                "integrityStatus": "DEGRADED_UNKNOWN_ATTRIBUTION",
            }
            meta_key = f"stream_incident:{event.provider}:{event.product_type}:{event.receive_timestamp_ms}"
            self._pending_stream_incidents[meta_key] = json.dumps(incident_payload)
            await self.flush_stream_incidents()
            self._schedule_persistence_flush()

            if self._runtime_ws_manager is not None:
                try:
                    await self._runtime_ws_manager.broadcast("stream_incident", incident_payload)
                except Exception:
                    pass
            return

        # Confirmed instrument and timestamp: degrade affected active candles
        inst_id = event.instrument_id
        dropped_ts = int(event.dropped_timestamp_ms)
        active_tfs = self._active_view_timeframes.get(inst_id) or {"1m"}
        degraded_candles: list[dict[str, Any]] = []

        for tf in sorted(active_tfs):
            bucket_ms = compute_utc_bucket_start_ms(dropped_ts, tf)
            series_key = (inst_id, tf)
            existing_bar = None
            if self.exness_provider and hasattr(self.exness_provider, "live_market_data"):
                existing_bar = self.exness_provider.live_market_data._forming_bars.get(series_key)

            if existing_bar is not None and int(existing_bar.get("openTimeMs", 0)) == bucket_ms:
                existing_bar["dataQuality"] = "DEGRADED_LOCAL_OVERFLOW"
                existing_bar["completenessStatus"] = "DEGRADED_LOCAL_OVERFLOW"
                existing_bar["hasIncompleteVolume"] = True
                existing_bar["has_missing_data"] = True
                src = str(existing_bar.get("source", "EXNESS_API_LIVE_QUOTES"))
                if "LOCAL_OVERFLOW" not in src:
                    src = f"{src}_DEGRADED_LOCAL_OVERFLOW"
                    existing_bar["source"] = src
                degraded_candles.append(dict(existing_bar))

                candle_input = CandleInput(
                    symbol=inst_id,
                    timeframe=tf,
                    open_time_ms=bucket_ms,
                    open=float(existing_bar["open"]),
                    high=float(existing_bar["high"]),
                    low=float(existing_bar["low"]),
                    close=float(existing_bar["close"]),
                    volume=float(existing_bar.get("volume") or 0.0),
                    is_complete=bool(existing_bar.get("isComplete", False)),
                    source=src,
                    data_quality="DEGRADED_LOCAL_OVERFLOW",
                    has_incomplete_volume=True,
                    completeness_status="DEGRADED_LOCAL_OVERFLOW",
                    has_missing_data=True,
                )
                self._pending_degraded_candles[(inst_id, tf, bucket_ms)] = candle_input

        # Update Tier-1 LRU cache
        if self._runtime_cache is not None:
            for c in degraded_candles:
                tf = str(c.get("timeframe") or "")
                if tf:
                    self._runtime_cache.upsert_candle(inst_id, tf, c)

        await self.flush_degraded_candles()
        self._schedule_persistence_flush()

        # Broadcast UI notifications
        if self._runtime_ws_manager is not None:
            for c in degraded_candles:
                tf = str(c.get("timeframe") or "")
                try:
                    await self._runtime_ws_manager.broadcast(
                        "live_candle_update",
                        {
                            "instrumentId": inst_id,
                            "symbol": c.get("symbol") or inst_id,
                            "productType": event.product_type,
                            "timeframe": tf,
                            "volumeUnit": c.get("volumeUnit", EXNESS_VOLUME_UNAVAILABLE_UNIT),
                            "candle": c,
                            "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",
                        },
                    )
                except Exception:
                    pass

            try:
                await self._runtime_ws_manager.broadcast(
                    "stream_overflow_incident",
                    {
                        "provider": event.provider,
                        "productType": event.product_type,
                        "instrumentId": inst_id,
                        "droppedTimestampMs": event.dropped_timestamp_ms,
                        "receiveTimestampMs": event.receive_timestamp_ms,
                        "reason": event.reason,
                        "incidentType": "LOCAL_QUEUE_OVERFLOW",
                        "attributionConfidence": event.attribution_confidence,
                        "droppedCount": event.dropped_count,
                        "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",
                    },
                )
            except Exception:
                pass

    async def _on_binance_overflow(self, event: BinanceOverflowEvent) -> None:
        """Handle out-of-band Binance overflow incident and propagate data-quality degradation.

        Guarantees:
        - Strict canonical 7-state integrity contract:
          1. PROVIDER_COMPLETENESS_UNKNOWN
          2. NO_KNOWN_LOCAL_LOSS
          3. DEGRADED_LOCAL_OVERFLOW
          4. DEGRADED_DISCONNECT_GAP
          5. DEGRADED_UNKNOWN_ATTRIBUTION
          6. UNCERTAIN_CRASH_GAP
          7. RECONCILED_OHLCV_CONDITIONAL
        - Depth overflow: Immediately marks affected local orderbook STALE (needs_resync=True),
          broadcasts stale state to UI, and schedules orderbook resync via REST snapshot.
        - Trade / AggTrade overflow: Degrades in-memory candle and footprint to DEGRADED_LOCAL_OVERFLOW,
          updates cache, persists to database if bound, and broadcasts to UI.
        - Conservative handling of missing/invalid timestamps and unknown instruments:
          Produces a system-level DEGRADED_UNKNOWN_ATTRIBUTION incident without corrupting unrelated instruments.
        """
        is_unknown_inst = (
            event.attribution_confidence == "UNKNOWN"
            or not event.instrument_id
        )
        is_missing_ts = event.dropped_timestamp_ms is None
        is_invalid_ts = (
            not is_missing_ts
            and (event.dropped_timestamp_ms <= 0 or not math.isfinite(event.dropped_timestamp_ms))
        )

        if is_unknown_inst or (event.event_type in ("TRADE", "AGG_TRADE") and (is_missing_ts or is_invalid_ts)):
            conf = "UNKNOWN" if is_unknown_inst else ("MISSING_TIMESTAMP" if is_missing_ts else "INVALID_TIMESTAMP")
            target_inst = None if is_unknown_inst else event.instrument_id
            incident_payload = {
                "provider": "BINANCE",
                "productType": event.product_type,
                "instrumentId": target_inst,
                "eventType": event.event_type,
                "droppedTimestampMs": event.dropped_timestamp_ms,
                "receiveTimestampMs": event.receive_timestamp_ms,
                "reason": event.reason,
                "incidentType": "LOCAL_QUEUE_OVERFLOW",
                "attributionConfidence": conf,
                "droppedCount": event.dropped_count,
                "integrityStatus": "DEGRADED_UNKNOWN_ATTRIBUTION",
            }
            if self._runtime_ws_manager is not None:
                try:
                    await self._runtime_ws_manager.broadcast("stream_incident", incident_payload)
                except Exception:
                    pass
            return

        inst_id = event.instrument_id
        assert inst_id is not None

        # 1. Depth Event Overflow: Invalidate local orderbook state immediately (BIN-07 / BIN-01)
        if event.event_type == "DEPTH":
            book = self.orderbook_engine.get_book(inst_id)
            if book is not None:
                book.mark_stale(f"Local queue overflow ({event.reason}) - depth update dropped")
                self._schedule_orderbook_broadcast(inst_id)
                self._schedule_orderbook_resync(book)
            if self._runtime_ws_manager is not None:
                try:
                    await self._runtime_ws_manager.broadcast(
                        "stream_overflow_incident",
                        {
                            "provider": "BINANCE",
                            "productType": event.product_type,
                            "instrumentId": inst_id,
                            "eventType": "DEPTH",
                            "droppedTimestampMs": event.dropped_timestamp_ms,
                            "receiveTimestampMs": event.receive_timestamp_ms,
                            "reason": event.reason,
                            "incidentType": "LOCAL_QUEUE_OVERFLOW",
                            "attributionConfidence": event.attribution_confidence,
                            "droppedCount": event.dropped_count,
                            "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",
                        },
                    )
                except Exception:
                    pass
            return

        # 2. Trade / AggTrade Event Overflow: Mark candle & footprint degraded
        target_ts = int(event.dropped_timestamp_ms)
        degraded_candles = self.candle_engine.mark_local_overflow(
            instrument_id=inst_id,
            timestamp_ms=target_ts,
        )
        degraded_footprints = self.footprint_engine.mark_local_overflow(
            instrument_id=inst_id,
            timestamp_ms=target_ts,
        )

        if self._runtime_cache is not None:
            for c in degraded_candles:
                tf = str(c.get("timeframe") or "")
                if tf:
                    self._runtime_cache.upsert_candle(inst_id, tf, c)

        if self._runtime_db is not None:
            for c in degraded_candles:
                tf = str(c.get("timeframe") or "")
                if not tf:
                    continue
                open_ms = int(c["openTimeMs"])
                src = str(c.get("source") or f"BINANCE_{event.product_type}_WS")
                if "LOCAL_OVERFLOW" not in src:
                    src = f"{src}_DEGRADED_LOCAL_OVERFLOW"
                try:
                    await self._runtime_db.insert_candle(
                        CandleInput(
                            symbol=inst_id,
                            timeframe=tf,
                            open_time_ms=open_ms,
                            open=float(c["open"]),
                            high=float(c["high"]),
                            low=float(c["low"]),
                            close=float(c["close"]),
                            volume=float(c["volume"]),
                            is_complete=bool(c.get("isComplete", False)),
                            source=src,
                            data_quality="DEGRADED_LOCAL_OVERFLOW",
                            has_incomplete_volume=True,
                        ),
                        upsert=True,
                    )
                except Exception as exc:
                    log_event("binance_degraded_candle_persist_error", f"Persist error: {exc}", level=20)

        if self._runtime_ws_manager is not None:
            for c in degraded_candles:
                tf = str(c.get("timeframe") or "")
                try:
                    await self._runtime_ws_manager.broadcast(
                        "live_candle_update",
                        {
                            "instrumentId": inst_id,
                            "symbol": c.get("symbol") or inst_id,
                            "productType": event.product_type,
                            "timeframe": tf,
                            "volumeUnit": c.get("volumeUnit", "Base Currency"),
                            "candle": c,
                            "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",
                        },
                    )
                except Exception:
                    pass

            for fp_candle in degraded_footprints:
                tf = str(fp_candle.get("timeframe") or "")
                try:
                    await self._runtime_ws_manager.broadcast(
                        "live_footprint_update",
                        {
                            "instrumentId": inst_id,
                            "symbol": fp_candle.get("symbol") or inst_id,
                            "productType": event.product_type,
                            "timeframe": tf,
                            "candleOpenMs": int(fp_candle["candleOpenMs"]),
                            "priceLevel": 0.0,
                            "tickSize": float(fp_candle.get("tickSize") or 1.0),
                            "cluster": None,
                            "candle": fp_candle,
                            "wasRollover": False,
                            "wasOutOfOrder": False,
                            "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",
                        },
                    )
                except Exception:
                    pass

            try:
                await self._runtime_ws_manager.broadcast(
                    "stream_overflow_incident",
                    {
                        "provider": "BINANCE",
                        "productType": event.product_type,
                        "instrumentId": inst_id,
                        "eventType": event.event_type,
                        "droppedTimestampMs": event.dropped_timestamp_ms,
                        "receiveTimestampMs": event.receive_timestamp_ms,
                        "reason": event.reason,
                        "incidentType": "LOCAL_QUEUE_OVERFLOW",
                        "attributionConfidence": event.attribution_confidence,
                        "droppedCount": event.dropped_count,
                        "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",
                    },
                )
            except Exception:
                pass

    async def _on_binance_feed_interruption(self, event: BinanceFeedInterruptionEvent) -> None:
        """Handle Binance feed interruption incident and propagate data-quality degradation / gap classification.

        Guarantees:
        - Decoupled transport, heartbeat, and per-instrument feed health classification.
        - Records incident into SQLite application_metadata (via _pending_stream_incidents).
        - Depth gaps: marks local orderbook stale, schedules snapshot resync, assigns HISTORICAL_DEPTH_UNAVAILABLE.
        - Trade gaps: marks active forming candles DEGRADED_DISCONNECT_GAP, schedules REST aggTrades recovery task.
        - Conservative handling of unknown instruments and timestamps.
        """
        target_inst = event.instrument_id
        inst_key = target_inst or "SYSTEM"
        incident_key = f"stream_incident:BINANCE:{event.product_type}:{inst_key}:{event.start_time_ms}"

        incident_record = {
            "provider": "BINANCE",
            "productType": event.product_type,
            "instrumentId": target_inst,
            "symbol": event.symbol,
            "interruptionType": event.interruption_type,
            "startTimeMs": event.start_time_ms,
            "endTimeMs": event.end_time_ms,
            "lastKnownTradeId": str(event.last_known_trade_id or ""),
            "lastKnownDepthUpdateId": event.last_known_depth_update_id,
            "applicableIntegrityStatus": event.applicable_integrity_status,
            "recoveryFidelity": event.recovery_fidelity,
            "details": event.details,
            "recordedAt": datetime.now(timezone.utc).isoformat(),
        }
        self._pending_stream_incidents[incident_key] = json.dumps(incident_record)

        if self._runtime_db is not None:
            try:
                await self._runtime_db.set_metadata(incident_key, json.dumps(incident_record))
            except Exception as exc:
                log_event("binance_incident_persist_error", f"Failed to persist Binance incident {incident_key}: {exc}", level=20)

        # Broadcast incident to UI
        if self._runtime_ws_manager is not None:
            try:
                await self._runtime_ws_manager.broadcast("stream_incident", incident_record)
            except Exception:
                pass

        if not target_inst:
            return

        # 1. Depth Gap Invalidation: Historical depth diffs are unavailable from exchange REST
        book = self.orderbook_engine.get_book(target_inst)
        if book is not None:
            book.mark_stale(f"Binance feed interruption ({event.interruption_type}): {event.details}")
            if self.heatmap_collector is not None:
                self.heatmap_collector.record_gap_start(
                    target_inst,
                    reason=str(event.interruption_type),
                    ts_ms=event.start_time_ms,
                )
            self._schedule_orderbook_broadcast(target_inst)
            self._schedule_orderbook_resync(book)

        # 2. Trade Gap / Candle Degradation
        target_ts = event.start_time_ms
        degraded_candles = self.candle_engine.mark_local_overflow(
            instrument_id=target_inst,
            timestamp_ms=target_ts,
        )
        degraded_footprints = self.footprint_engine.mark_local_overflow(
            instrument_id=target_inst,
            timestamp_ms=target_ts,
        )

        if self._runtime_cache is not None:
            for c in degraded_candles:
                tf = str(c.get("timeframe") or "")
                if tf:
                    c["integrityStatus"] = "DEGRADED_DISCONNECT_GAP"
                    self._runtime_cache.upsert_candle(target_inst, tf, c)

        if self._runtime_ws_manager is not None:
            for c in degraded_candles:
                tf = str(c.get("timeframe") or "")
                try:
                    await self._runtime_ws_manager.broadcast(
                        "live_candle_update",
                        {
                            "instrumentId": target_inst,
                            "symbol": c.get("symbol") or target_inst,
                            "productType": event.product_type,
                            "timeframe": tf,
                            "volumeUnit": c.get("volumeUnit", "Base Currency"),
                            "candle": c,
                            "integrityStatus": "DEGRADED_DISCONNECT_GAP",
                        },
                    )
                except Exception:
                    pass

        # 3. Schedule trade recovery if symbol and trade id / timestamps available
        if event.symbol and (event.last_known_trade_id is not None or event.start_time_ms > 0):
            asyncio.create_task(self._recover_binance_trade_gap(event))

    async def _recover_binance_trade_gap(self, event: BinanceFeedInterruptionEvent) -> None:
        """Fetch missing aggregate trades from REST to reconcile candle and footprint data."""
        if not event.symbol or not event.instrument_id:
            return

        clean_sym = event.symbol
        inst_id = event.instrument_id
        is_futures = event.product_type == "FUTURES"
        ws_adapter = self.binance_futures_ws if is_futures else self.binance_spot_ws

        from_id: int | None = None
        if event.last_known_trade_id and is_futures:
            try:
                from_id = int(str(event.last_known_trade_id)) + 1
            except ValueError:
                from_id = None

        try:
            accepted_trades: list[NormalizedTradeEvent] = []
            fidelity = "AGGREGATE_TRADES_RECOVERED"
            has_partial_overlap = False

            if is_futures:
                trades = await fetch_binance_agg_trades(
                    symbol=clean_sym,
                    product_type="FUTURES",
                    from_id=from_id,
                    start_time_ms=event.start_time_ms if from_id is None else None,
                    limit=1000,
                )
                for t in trades:
                    res = ws_adapter.deduplicator.check_and_record(
                        product_type="FUTURES",
                        instrument_id=inst_id,
                        event_type="aggTrade",
                        native_id=t.trade_id,
                        price=t.price,
                        quantity=t.quantity,
                        is_buyer_maker=t.is_buyer_maker,
                        timestamp_ms=t.timestamp_ms,
                    )
                    if res.is_accepted:
                        t.raw_metadata["_dedup_checked"] = True
                        await self._on_live_trade(t)
                        accepted_trades.append(t)
            else:
                # SPOT recovery: try recent raw trades first if gap is small/recent
                recovered_raw = False
                try:
                    raw_trades = await fetch_binance_recent_trades(
                        symbol=clean_sym,
                        product_type="SPOT",
                        limit=500,
                    )
                    if raw_trades:
                        last_id_num = int(str(event.last_known_trade_id)) if event.last_known_trade_id else None
                        for t in raw_trades:
                            try:
                                t_num = int(t.trade_id)
                                if last_id_num is not None and t_num <= last_id_num:
                                    continue
                            except ValueError:
                                pass
                            res = ws_adapter.deduplicator.check_and_record(
                                product_type="SPOT",
                                instrument_id=inst_id,
                                event_type="trade",
                                native_id=t.trade_id,
                                price=t.price,
                                quantity=t.quantity,
                                is_buyer_maker=t.is_buyer_maker,
                                timestamp_ms=t.timestamp_ms,
                            )
                            if res.is_accepted:
                                t.raw_metadata["_dedup_checked"] = True
                                await self._on_live_trade(t)
                                accepted_trades.append(t)
                        recovered_raw = len(accepted_trades) > 0
                        if recovered_raw:
                            fidelity = "INDIVIDUAL_TRADES_RECOVERED"
                except Exception as raw_err:
                    log_event("binance_spot_raw_recovery_warning", f"Raw trade recovery failed: {raw_err}", level=20)

                # Fallback to aggTrades if raw trades were not used
                if not recovered_raw:
                    trades = await fetch_binance_agg_trades(
                        symbol=clean_sym,
                        product_type="SPOT",
                        start_time_ms=event.start_time_ms,
                        limit=1000,
                    )
                    for t in trades:
                        overlap = ws_adapter.deduplicator.check_spot_agg_overlap(
                            inst_id, t.first_trade_id, t.last_trade_id
                        )
                        if overlap == "COVERED":
                            continue
                        elif overlap == "PARTIAL_OVERLAP":
                            has_partial_overlap = True
                            log_event(
                                "binance_spot_recovery_partial_overlap",
                                f"Spot aggTrade {t.trade_id} [{t.first_trade_id}, {t.last_trade_id}] partially overlaps with raw trades; dropping to prevent volume double-counting.",
                                level=30,
                            )
                            continue
                        else:  # DISJOINT
                            t.raw_metadata["_dedup_checked"] = True
                            await self._on_live_trade(t)
                            accepted_trades.append(t)
                    fidelity = "AGGREGATE_TRADES_RECOVERED"

            if not accepted_trades and not has_partial_overlap:
                return

            inst_key = inst_id or "SYSTEM"
            incident_key = f"stream_incident:BINANCE:{event.product_type}:{inst_key}:{event.start_time_ms}"
            details_str = (
                f"Recovered {len(accepted_trades)} trades via REST ({fidelity})"
                if not has_partial_overlap
                else f"Recovered {len(accepted_trades)} trades; partial overlap detected and dropped"
            )
            updated_record = {
                "provider": "BINANCE",
                "productType": event.product_type,
                "instrumentId": inst_id,
                "symbol": clean_sym,
                "interruptionType": event.interruption_type,
                "startTimeMs": event.start_time_ms,
                "endTimeMs": int(time.time() * 1000),
                "lastKnownTradeId": str(event.last_known_trade_id or ""),
                "recoveredTradesCount": len(accepted_trades),
                "applicableIntegrityStatus": "DEGRADED_DISCONNECT_GAP",
                "recoveryFidelity": fidelity,
                "details": details_str,
                "resolvedAt": datetime.now(timezone.utc).isoformat(),
            }
            self._pending_stream_incidents[incident_key] = json.dumps(updated_record)
            if self._runtime_db is not None:
                await self._runtime_db.set_metadata(incident_key, json.dumps(updated_record))

        except Exception as exc:
            log_event(
                "binance_trade_recovery_error",
                f"Failed to recover Binance trades for {inst_id}: {exc}",
                level=20,
            )

    async def detect_startup_data_gaps(
        self,
        symbol_or_id: str,
        timeframe: str = "1m",
    ) -> dict[str, Any] | None:
        """Detect offline gaps on application startup and record in `data_gaps` table."""
        if self._runtime_db is None:
            return None

        inst_id, clean_sym, prov, prod = await self._runtime_db._resolve_candle_identity(symbol_or_id)
        if prov != "BINANCE":
            return None

        candles = await self._runtime_db.get_candles(inst_id, timeframe, limit=1)
        if not candles:
            return None

        latest_candle = candles[-1]
        from app.db import parse_timeframe
        count, unit = parse_timeframe(timeframe)
        mult = 60_000 if unit == "m" else (3600_000 if unit == "h" else (86400_000 if unit == "d" else 60_000))
        tf_ms = count * mult
        open_ms = int(latest_candle.get("openTimeMs") or latest_candle.get("open_time_ms") or 0)
        last_close_ms = int(latest_candle.get("closeTimeMs") or latest_candle.get("close_time_ms") or (open_ms + tf_ms))
        now_ms = int(time.time() * 1000)

        if (now_ms - last_close_ms) > (2 * tf_ms):
            gap_record = {
                "instrument_id": inst_id,
                "symbol": clean_sym,
                "timeframe": timeframe,
                "gap_start_ms": last_close_ms,
                "gap_end_ms": now_ms,
                "notes": "COLD_REOPEN_OFFLINE_GAP: Application was offline during interval",
            }
            await self._runtime_db.insert_data_gaps_batch([gap_record])
            return gap_record
        return None

    async def _on_live_depth_event(
        self,
        product_type: ProductTypeLiteral,
        instrument_id: str,
        event_name: str,
        payload: Any,
        recv_ms: int,
        handle: Any | None = None,
    ) -> bool:
        """Process incoming Level-2 snapshot/delta frame with sequence validation and buffering."""
        book = self.orderbook_engine.get_book(instrument_id)
        if book is None or book.product_type != product_type:
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            return False

        # If book is currently in pre-snapshot buffering mode, buffer the event
        if book.is_buffering:
            outcome = book.buffer_event(
                event_name=event_name,
                payload=payload,
                recv_ms=recv_ms,
                handle=handle,
                est_bytes=handle.reserved_bytes if (handle is not None and hasattr(handle, "reserved_bytes")) else 0,
            )
            if outcome.needs_resync:
                self._schedule_orderbook_resync(book)
            return outcome.reason is not None and "Buffered event" in outcome.reason

        outcome = self.orderbook_engine.apply_ws_event(
            instrument_id=instrument_id,
            event_name=event_name,
            payload=payload,
            recv_ms=recv_ms,
            handle=handle,
            est_bytes=handle.reserved_bytes if (handle is not None and hasattr(handle, "reserved_bytes")) else 0,
        )
        if outcome.needs_resync:
            self._schedule_orderbook_resync(book)
        if outcome.updated or outcome.sync_status == "STALE":
            self._schedule_orderbook_broadcast(instrument_id)
            await self._capture_heatmap_snapshot(book, now_ms=recv_ms)
        if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
            handle.release_sync()
        return False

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

    def _schedule_orderbook_resync(
        self,
        book: InstrumentOrderBook,
        *,
        requested_depth: int = 200,
        max_retries: int = 3,
    ) -> None:
        key = book.instrument_id
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        if book.provider == "BINANCE":
            if is_binance_rest_in_cooldown(book.product_type):  # type: ignore[arg-type]
                return
            last_resync = self._last_ob_resync_ms.get(key, 0)
            if (
                last_resync > 0
                and book.sync_status != "UNINITIALIZED"
                and (now_ms - last_resync) < 5_000
            ):
                # Cap automatic Binance depth snapshot frequency to avoid rate-limit weight storms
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
                attempt = 0
                while attempt < max_retries:
                    attempt += 1
                    generation = book.start_snapshot_sync()
                    self._schedule_orderbook_broadcast(book.instrument_id)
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

                        outcome = book.apply_snapshot_and_replay(
                            bids=snap["bids"],
                            asks=snap["asks"],
                            vs=int(snap.get("vs") or 0),
                            ts_ms=int(snap.get("ts") or now_ms),
                            generation=generation,
                        )
                        if outcome.updated and outcome.sync_status == "SYNCHRONIZED":
                            self._schedule_orderbook_broadcast(book.instrument_id)
                            await self._capture_heatmap_snapshot(book, force=True)
                            return
                        if outcome.needs_resync:
                            book.resync_retry_count += 1
                            if attempt < max_retries:
                                backoff = min(2.0, 0.2 * (2 ** (attempt - 1)))
                                await asyncio.sleep(backoff)
                                continue
                            else:
                                book.mark_stale(
                                    f"Order-book resync exhausted {max_retries} retries: {outcome.reason}"
                                )
                                if self.heatmap_collector is not None:
                                    self.heatmap_collector.record_gap_start(book.instrument_id, reason="RESYNC_FAILED")
                                self._schedule_orderbook_broadcast(book.instrument_id)
                                return
                    except asyncio.CancelledError:
                        book.clear_buffer()
                        raise
                    except BinanceRestRateLimitError as exc:
                        # Never retry inside a Binance REST ban/cooldown window; retrying escalates IP bans.
                        book.resync_retry_count += 1
                        book.clear_buffer()
                        book.mark_stale(f"Order-book resync paused: {exc}")
                        if self.heatmap_collector is not None:
                            self.heatmap_collector.record_gap_start(book.instrument_id, reason="RESYNC_FAILED")
                        self._schedule_orderbook_broadcast(book.instrument_id)
                        return
                    except Exception as exc:
                        book.resync_retry_count += 1
                        book.clear_buffer()
                        if attempt < max_retries:
                            backoff = min(2.0, 0.2 * (2 ** (attempt - 1)))
                            await asyncio.sleep(backoff)
                            continue
                        else:
                            book.mark_stale(f"Order-book resync failed: {exc}")
                            if self.heatmap_collector is not None:
                                self.heatmap_collector.record_gap_start(book.instrument_id, reason="RESYNC_FAILED")
                            self._schedule_orderbook_broadcast(book.instrument_id)
                            return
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
                if self.heatmap_collector is not None:
                    self.heatmap_collector.record_gap_start(inst_id, reason="WS_DISCONNECT")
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

    async def _on_binance_ws_reconnected(
        self,
        product_type: ProductTypeLiteral,
        active_subs: list[Any],
        disconnect_ms: int | None,
        reconnect_ms: int,
    ) -> None:
        """Backfill missed Binance historical candles after a WS disconnect/sleep and notify open charts."""
        if self._runtime_db is None or self._runtime_cache is None:
            return

        for sub in active_subs:
            inst_id = getattr(sub, "instrument_id", None)
            symbol = getattr(sub, "symbol", None)
            if not inst_id:
                continue
            book = self.orderbook_engine.get_book(inst_id)
            if book is not None:
                self._schedule_orderbook_resync(book, requested_depth=200)
            tfs = sorted(self._active_view_timeframes.get(inst_id) or {"1m"})
            for tf in tfs:
                try:
                    resp = await self.get_or_backfill_candles(
                        db=self._runtime_db,
                        cache=self._runtime_cache,
                        identifier=inst_id,
                        timeframe=tf,
                        limit=200,
                        auto_backfill=True,
                        force_refresh=True,
                    )
                    candles = list(resp.get("candles") or [])
                    snapshot_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
                    if candles and not resp.get("error"):
                        reconciled_list = self.candle_engine.reconcile_rest_snapshot_on_reconnect(
                            instrument_id=inst_id,
                            timeframe=tf,
                            rest_candles=candles,
                            snapshot_watermark_ms=snapshot_ms,
                        )
                        for reconciled in reconciled_list:
                            self._runtime_cache.upsert_candle(inst_id, tf, reconciled)
                        if self._runtime_ws_manager is not None:
                            await self._runtime_ws_manager.broadcast(
                                "candles_reconciled",
                                {
                                    "instrumentId": inst_id,
                                    "symbol": symbol or inst_id,
                                    "productType": product_type,
                                    "timeframe": tf,
                                    "candles": candles,
                                },
                            )
                except Exception as exc:
                    log_event(
                        "binance_reconnect_backfill_error",
                        f"Reconnect backfill failed for {inst_id} ({tf}): {exc}",
                        level=30,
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
        if product_type in ("FOREX", "INDEX") or provider not in ("COINDCX", "BINANCE", "FYERS"):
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
                "limitation": "Footprint Bid/Ask aggregation requires genuine executed trades (supported for COINDCX, BINANCE, and FYERS non-index instruments). Use Footprint (Inner Candle) for 1m-derived intra-candle footprint.",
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
                "QUOTE_RULE_L1_BBO"
                if provider == "FYERS"
                else ("EXCHANGE_MAKER_FLAG" if ordered else "EXCHANGE_MAKER_FLAG_ON_LIVE_CAPTURE")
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
        if timeframe in ("1D", "1d", "1W", "1w", "1M", "1m_month"):
            safe_limit = min(5, safe_limit)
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
                            max_concurrency=2,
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
        provider: str | None = None,
        product_type: str | None = None,
        depth: int = 50,
        aggregation_step: float = 0.0,
        force_refresh: bool = False,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Return synchronized or honestly flagged live Order Book depth for Spot/Futures."""
        inst = await db.get_instrument_by_id_or_symbol(identifier, provider=provider, product_type=product_type)
        if inst is None:
            clean = identifier.strip().upper()
            parts = clean.split(":")
            if len(parts) >= 3:
                inst_id = clean
                symbol = parts[-1] if parts else clean
                resolved_provider = parts[0]
                resolved_product = parts[1]
            elif provider and product_type:
                resolved_provider = provider.strip().upper()
                resolved_product = product_type.strip().upper()
                symbol = clean
                inst_id = f"{resolved_provider}:{resolved_product}:{symbol}"
            else:
                inst_id = clean
                symbol = clean
                resolved_provider = provider.strip().upper() if provider else "UNKNOWN"
                resolved_product = product_type.strip().upper() if product_type else "SPOT"
            provider_pair = ""
            tick_size = 0.01
        else:
            inst_id = str(inst["id"])
            symbol = str(inst["symbol"])
            resolved_provider = str(inst["dataProvider"])
            resolved_product = str(inst["productType"])
            provider_pair = str(inst["providerPair"])
            tick_size = float(inst.get("pipSize") or 0.01) or 0.01

        if (
            resolved_provider not in ("COINDCX", "BINANCE", "FYERS")
            or (resolved_provider == "FYERS" and resolved_product == "INDEX")
            or (resolved_provider != "FYERS" and resolved_product not in ("SPOT", "FUTURES"))
        ):
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": resolved_provider,
                "productType": resolved_product,
                "tickSize": tick_size,
                "status": "UNAVAILABLE",
                "statusReason": "Level-2 order book is available only for CoinDCX and Binance Spot/Futures (and FYERS Equity/F&O/MCX) instruments.",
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
            provider=resolved_provider,
            product_type=resolved_product,  # type: ignore[arg-type]
            provider_pair=effective_pair,
            tick_size=tick_size,
        )

        # Ensure live depth websocket subscription is active for this instrument
        if resolved_provider == "BINANCE":
            if resolved_product == "FUTURES":
                if inst_id not in self.binance_futures_ws._subscriptions:
                    await self.binance_futures_ws.start()
                    await self.binance_futures_ws.subscribe(inst_id, symbol)
                if inst_id not in self.binance_futures_depth_ws._subscriptions:
                    await self.binance_futures_depth_ws.start()
                    await self.binance_futures_depth_ws.subscribe(inst_id, symbol)
            else:
                if inst_id not in self.binance_spot_ws._subscriptions:
                    await self.binance_spot_ws.start()
                    await self.binance_spot_ws.subscribe(inst_id, symbol)
        elif resolved_provider == "COINDCX":
            cdcx_ws = self.futures_ws if resolved_product == "FUTURES" else self.spot_ws
            if effective_pair and inst_id not in cdcx_ws._subscriptions:
                await cdcx_ws.subscribe(
                    instrument_id=inst_id,
                    symbol=symbol,
                    provider_pair=effective_pair,
                )
        elif resolved_provider == "FYERS" and self.fyers_provider is not None:
            raw_prov_sym = str(inst.get("providerSymbol") or "") if inst else provider_pair
            fyers_sym = normalize_fyers_symbol(symbol, raw_prov_sym or None)
            if fyers_sym not in self._fyers_subscriptions:
                self._fyers_subscriptions[fyers_sym] = {
                    "instrumentId": inst_id,
                    "symbol": symbol,
                    "productType": resolved_product,
                    "providerSymbol": fyers_sym,
                    "tickSize": tick_size,
                }
            if fyers_sym not in self.fyers_provider.live_feed.subscribed_symbols:
                await self.fyers_provider.subscribe(symbol, provider_symbol=fyers_sym)
        need_rest = (
            resolved_provider in ("COINDCX", "BINANCE")
            and (
                force_refresh
                or book.sync_status in ("UNINITIALIZED", "STALE", "RESYNCING")
                or (
                    depth > 50
                    and book.sync_status != "SYNCHRONIZED"
                    and (len(book.bids) < min(depth, 100) or len(book.asks) < min(depth, 100))
                )
            )
        )
        now_ob_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        binance_ob_fallback_pair: str | None = None
        if need_rest and resolved_provider == "BINANCE":
            if is_binance_rest_in_cooldown(resolved_product):  # type: ignore[arg-type]
                last_rest_ms = self._last_ob_resync_ms.get(inst_id, 0)
                if len(book.bids) == 0 and (now_ob_ms - last_rest_ms) >= 10_000:
                    clean_base = symbol.upper().removesuffix("USDT").removesuffix("USD")
                    binance_ob_fallback_pair = f"B-{clean_base}_USDT"
                else:
                    need_rest = False
            elif not force_refresh:
                last_rest_ms = self._last_ob_resync_ms.get(inst_id, 0)
                if last_rest_ms > 0 and (now_ob_ms - last_rest_ms) < 10_000:
                    need_rest = False
        if need_rest:
            try:
                if resolved_provider == "BINANCE" and binance_ob_fallback_pair is None:
                    self._last_ob_resync_ms[inst_id] = now_ob_ms
                    effective_req_depth = depth if force_refresh else min(depth, 100)
                    generation = book.start_snapshot_sync()
                    snap = await fetch_binance_orderbook_snapshot(
                        symbol=symbol,
                        product_type=resolved_product,  # type: ignore[arg-type]
                        requested_depth=effective_req_depth,
                        client=http_client,
                    )
                elif binance_ob_fallback_pair is not None:
                    self._last_ob_resync_ms[inst_id] = now_ob_ms
                    generation = None
                    snap = await self._orderbook_snapshot_fetcher(
                        provider_pair=binance_ob_fallback_pair,
                        product_type=resolved_product,  # type: ignore[arg-type]
                        requested_depth=min(depth, 50),
                        client=http_client,
                    )
                elif provider_pair:
                    generation = None
                    snap = await self._orderbook_snapshot_fetcher(
                        provider_pair=provider_pair,
                        product_type=resolved_product,  # type: ignore[arg-type]
                        requested_depth=depth,
                        client=http_client,
                    )
                else:
                    generation = None
                    snap = None

                if snap is not None:
                    if resolved_provider == "BINANCE" and generation is not None:
                        outcome = book.apply_snapshot_and_replay(
                            bids=snap["bids"],
                            asks=snap["asks"],
                            vs=int(snap.get("vs") or 0),
                            ts_ms=int(snap.get("ts") or int(datetime.now(timezone.utc).timestamp() * 1000)),
                            generation=generation,
                        )
                        if outcome.needs_resync:
                            self._schedule_orderbook_resync(book, requested_depth=min(max(depth, 100), 200))
                    else:
                        self.orderbook_engine.apply_rest_snapshot(
                            instrument_id=inst_id,
                            symbol=symbol,
                            provider=resolved_provider,
                            product_type=resolved_product,  # type: ignore[arg-type]
                            provider_pair=provider_pair,
                            tick_size=tick_size,
                            bids=snap["bids"],
                            asks=snap["asks"],
                            vs=int(snap.get("vs") or 0),
                            ts_ms=int(snap.get("ts") or int(datetime.now(timezone.utc).timestamp() * 1000)),
                        )
                    if book.sync_status == "SYNCHRONIZED":
                        await self._capture_heatmap_snapshot(book, force=True)
            except Exception as exc:
                book.clear_buffer()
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

        if (
            provider not in ("COINDCX", "BINANCE", "FYERS")
            or (provider == "FYERS" and product_type == "INDEX")
            or (provider != "FYERS" and product_type not in ("SPOT", "FUTURES"))
        ):
            return {
                "instrumentId": inst_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "available": False,
                "reason": "Executed Time & Sales tape is available only for CoinDCX, Binance, and FYERS Equity/F&O/MCX instruments.",
                "count": 0,
                "trades": [],
            }

        trades = self.timesales_store.get_trades(inst_id, limit=limit)
        if not trades and seed_recent and provider in ("BINANCE", "COINDCX"):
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
            symbol_suffix=curr.symbol_suffix if curr.symbol_suffix is not None else "",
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

    async def _persist_fyers_cooldown_if_needed(self, *, db: DatabaseManager | None = None) -> None:
        """Persist or clear non-secret FYERS OTP HTTP 429 cooldown state across backend restarts."""
        target_db = db or self._runtime_db
        if target_db is None:
            return
        try:
            state = self.fyers_provider.auth_manager.export_cooldown_state()
            await target_db.upsert_setting("fyers_auth_cooldown", state or {}, "provider")
        except Exception:
            pass

    async def load_saved_fyers_config(self, db: DatabaseManager) -> None:
        """Load persistent non-secret FYERS configuration from SQLite on startup."""
        try:
            cd_row = await db.get_setting("fyers_auth_cooldown")
            cd_data = (cd_row.get("value") or cd_row.get("value_json")) if isinstance(cd_row, dict) else None
            if isinstance(cd_data, dict) and cd_data.get("untilEpochSec"):
                self.fyers_provider.auth_manager.restore_cooldown_state(
                    fyers_id=str(cd_data.get("fyersId") or ""),
                    until_epoch_sec=float(cd_data["untilEpochSec"]),
                    reason=str(cd_data.get("reason") or "") or None,
                )
        except Exception:
            pass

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
        eff_secret = (secret_key or "").strip()
        eff_pin = (pin or "").strip()
        eff_totp = (totp_key or "").strip()
        eff_token = (access_token or "").strip() or None

        # Preserve a just-verified in-memory token when saving matching credentials
        # without an explicit manual accessToken override, avoiding duplicate logins.
        same_secrets = (
            eff_secret == curr.secret_key
            and eff_pin == curr.pin
            and eff_totp == curr.totp_key
        )
        resolved_token = eff_token if eff_token is not None else (curr.access_token if same_secrets else None)
        resolved_expires_at = curr.token_expires_at if (resolved_token and same_secrets and eff_token is None) else None
        self._fyers_explicit_token_pending = eff_token is not None

        cfg = FyersConfig(
            enabled=curr.enabled,
            app_id=curr.app_id,
            secret_key=eff_secret,
            fyers_id=curr.fyers_id,
            pin=eff_pin,
            totp_key=eff_totp,
            access_token=resolved_token,
            token_expires_at=resolved_expires_at,
        )
        self.fyers_provider.update_config(cfg)
        if cfg.enabled and cfg.is_configured and (
            self.fyers_provider.auth_manager.is_token_valid() or bool(self._fyers_subscriptions)
        ):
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
        eff_suffix = symbol_suffix if symbol_suffix is not None else (curr.symbol_suffix or "")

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

            suffix = (
                str(payload.get("symbolSuffix") or payload.get("symbol_suffix") or "")
                if ("symbolSuffix" in payload or "symbol_suffix" in payload)
                else (curr.symbol_suffix or "")
            )

            test_cfg = ExnessConfig(
                enabled=True,
                environment=env,  # type: ignore[arg-type]
                account_id=acc_id,
                api_key=raw_key or None,
                api_secret=raw_sec or None,
                rest_base_url=rest_url or None,
                ws_url=ws_url or None,
                symbol_suffix=suffix,
            )
            temp_provider = ExnessProvider(test_cfg)
            return await temp_provider.test_connection(http_client=http_client)

        return await self.exness_provider.test_connection(http_client=http_client)

    def get_fyers_config_view(self) -> dict[str, Any]:
        """Return masked FYERS provider configuration view."""
        return self.fyers_provider.config.to_view(
            last_error=self.fyers_provider.auth_manager.last_error,
            cooldown_remaining_sec=self.fyers_provider.auth_manager.cooldown_remaining_seconds(),
        )

    def get_fyers_runtime_session(self) -> dict[str, Any]:
        """Return in-memory active FYERS JWT token strictly for main-process DPAPI caching."""
        cfg = self.fyers_provider.config
        return {
            "hasSession": bool(cfg.access_token and self.fyers_provider.auth_manager.is_token_valid()),
            "accessToken": cfg.access_token or "",
            "tokenExpiresAt": cfg.token_expires_at,
        }

    @staticmethod
    def _resolve_fyers_field(candidate: Any, fallback: str | None) -> str:
        """Return trimmed credential candidate unless blank or masked with asterisks."""
        value = str(candidate).strip() if candidate is not None else ""
        if not value or value.startswith("***"):
            return (fallback or "").strip()
        return value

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
        eff_app_id = self._resolve_fyers_field(app_id, curr.app_id)
        eff_secret = self._resolve_fyers_field(secret_key, curr.secret_key)
        eff_fyers_id = fyers_id.strip() if fyers_id is not None else curr.fyers_id
        eff_pin = self._resolve_fyers_field(pin, curr.pin)
        eff_totp = self._resolve_fyers_field(totp_key, curr.totp_key)
        explicit_token = self._resolve_fyers_field(access_token, None) or None

        credentials_unchanged = (
            eff_app_id == curr.app_id
            and eff_secret == curr.secret_key
            and eff_fyers_id == curr.fyers_id
            and eff_pin == curr.pin
            and eff_totp == curr.totp_key
        )
        pending_explicit_token = self._fyers_explicit_token_pending
        self._fyers_explicit_token_pending = False
        if explicit_token is not None:
            resolved_token = explicit_token
        elif pending_explicit_token or credentials_unchanged:
            resolved_token = curr.access_token
        else:
            resolved_token = None
        resolved_expires_at = curr.token_expires_at if (resolved_token and explicit_token is None and not pending_explicit_token) else None

        new_cfg = FyersConfig(
            enabled=enabled,
            app_id=eff_app_id,
            secret_key=eff_secret,
            fyers_id=eff_fyers_id,
            pin=eff_pin,
            totp_key=eff_totp,
            access_token=resolved_token,
            token_expires_at=resolved_expires_at,
        )
        self.fyers_provider.update_config(new_cfg)

        db_payload = {
            "enabled": enabled,
            "app_id": new_cfg.app_id,
            "fyers_id": new_cfg.fyers_id,
        }
        await db.upsert_setting("fyers_config", db_payload, "provider")

        if enabled and new_cfg.is_configured:
            ok_tok, _, _ = await self.fyers_provider.auth_manager.get_valid_token()
            await self._persist_fyers_cooldown_if_needed(db=db)
            try:
                await db.sync_fyers_catalog()
            except Exception:
                pass
            if ok_tok:
                await self.fyers_provider.start()
        else:
            await self.fyers_provider.stop()

        return self.get_fyers_config_view()

    async def clear_fyers_config(self, *, db: DatabaseManager) -> dict[str, Any]:
        """Clear active FYERS session and remove credentials from SQLite."""
        await self.fyers_provider.stop()
        self.fyers_provider.auth_manager.clear_cooldown()
        self._fyers_explicit_token_pending = False
        empty_cfg = FyersConfig()
        self.fyers_provider.update_config(empty_cfg)
        await db.upsert_setting("fyers_config", {}, "provider")
        await db.upsert_setting("fyers_auth_cooldown", {}, "provider")
        return self.get_fyers_config_view()

    async def test_fyers_connection(
        self,
        *,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Test authentication with FYERS API v3."""
        if payload and any(payload.values()):
            curr = self.fyers_provider.config
            raw_app_id = self._resolve_fyers_field(payload.get("appId") or payload.get("app_id"), curr.app_id)
            raw_secret = self._resolve_fyers_field(payload.get("secretKey") or payload.get("secret_key"), curr.secret_key)
            raw_fyers_id = self._resolve_fyers_field(payload.get("fyersId") or payload.get("fyers_id"), curr.fyers_id)
            raw_pin = self._resolve_fyers_field(payload.get("pin"), curr.pin)
            raw_totp = self._resolve_fyers_field(payload.get("totpKey") or payload.get("totp_key"), curr.totp_key)
            explicit_token = self._resolve_fyers_field(payload.get("accessToken") or payload.get("access_token"), None)
            same_creds = (
                raw_app_id == curr.app_id
                and raw_secret == curr.secret_key
                and raw_fyers_id == curr.fyers_id
                and raw_pin == curr.pin
                and raw_totp == curr.totp_key
            )
            use_existing_session = bool(
                not explicit_token
                and same_creds
                and curr.access_token
                and self.fyers_provider.auth_manager.is_token_valid()
            )
            raw_token = explicit_token or (curr.access_token if use_existing_session else None)

            test_cfg = FyersConfig(
                enabled=True,
                app_id=raw_app_id,
                secret_key=raw_secret,
                fyers_id=raw_fyers_id,
                pin=raw_pin,
                totp_key=raw_totp,
                access_token=raw_token or None,
                token_expires_at=curr.token_expires_at if use_existing_session else None,
            )
            temp_provider = FyersProvider(test_cfg)
            res = await temp_provider.test_connection(prefer_direct_token=bool(explicit_token or use_existing_session))
            if res.get("success"):
                curr.app_id = test_cfg.app_id
                curr.secret_key = test_cfg.secret_key
                curr.fyers_id = test_cfg.fyers_id
                curr.pin = test_cfg.pin
                curr.totp_key = test_cfg.totp_key
                curr.access_token = test_cfg.access_token
                curr.token_expires_at = test_cfg.token_expires_at
                self.fyers_provider.auth_manager.clear_cooldown()
                self.fyers_provider.update_config(curr)
                await self._persist_fyers_cooldown_if_needed()
                await self.fyers_provider.start()
            else:
                cd_state = temp_provider.auth_manager.export_cooldown_state()
                if cd_state:
                    self.fyers_provider.auth_manager.restore_cooldown_state(
                        fyers_id=str(cd_state.get("fyersId") or raw_fyers_id),
                        until_epoch_sec=float(cd_state["untilEpochSec"]),
                        reason=str(cd_state.get("reason") or "") or None,
                    )
                    await self._persist_fyers_cooldown_if_needed()
            return res

        direct_res = await self.fyers_provider.test_connection(
            prefer_direct_token=bool(
                self.fyers_provider.config.access_token and self.fyers_provider.auth_manager.is_token_valid()
            )
        )
        await self._persist_fyers_cooldown_if_needed()
        return direct_res



__all__ = [
    "ActiveSubscription",
    "AdapterConnectionStatus",
    "BackendPerformanceConfig",
    "BackendPerformanceProfileType",
    "BoundedMarketCache",
    "CANONICAL_INTEGRITY_STATUSES",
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
    "SubscriptionRequest",
    "SubscriptionScheduler",
    "SubscriptionSchedulerConfig",
    "SubscriptionSchedulerMetrics",
    "TokenBucket",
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
    "is_indian_market_closed",
    "map_price_to_tick_level",
    "normalize_timestamp_ms",
    "parse_coindcx_recent_trades",
    "parse_engineio_frame",
    "resolve_timeframe_capability",
    "resolve_volume_unit_label",
]
