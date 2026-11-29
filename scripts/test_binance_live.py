"""Live Integration Verification Script for Binance Level 2 Order Book & Trades."""

import sys
sys.path.insert(0, 'backend')
import asyncio
from datetime import datetime, timezone
import json
import time

from app.market_data.binance.client import (
    fetch_binance_klines,
    fetch_binance_orderbook_snapshot,
)
from app.market_data.binance.ws import BinanceWebSocketAdapter
from app.market_data.orderbook_engine import InstrumentOrderBook, OrderBookEngine
from app.market_data.trade_processor import NormalizedTradeEvent


async def main():
    print("=" * 60)
    print("TESTING BINANCE LEVEL 2 MARKET DATA INTEGRATION")
    print("=" * 60)

    # 1. Test REST Depth Snapshot for Spot and Futures
    print("\n[1] Fetching Spot Depth Snapshot for BTCUSDT...")
    spot_snap = await fetch_binance_orderbook_snapshot(
        symbol="BTCUSDT",
        product_type="SPOT",
        requested_depth=1000,
    )
    print(f"  Spot vs: {spot_snap['vs']}, bids: {len(spot_snap['bids'])}, asks: {len(spot_snap['asks'])}")
    assert len(spot_snap["bids"]) >= 500, f"Expected >=500 bids, got {len(spot_snap['bids'])}"
    assert len(spot_snap["asks"]) >= 500, f"Expected >=500 asks, got {len(spot_snap['asks'])}"
    best_bid = spot_snap["bids"][0][0]
    best_ask = spot_snap["asks"][0][0]
    print(f"  Spot Spread: Best Bid = {best_bid}, Best Ask = {best_ask}, Spread = {best_ask - best_bid:.2f}")
    assert best_bid < best_ask, "Crossed snapshot!"

    print("\n[2] Fetching Futures Depth Snapshot for BTCUSDT...")
    fut_snap = await fetch_binance_orderbook_snapshot(
        symbol="BTCUSDT",
        product_type="FUTURES",
        requested_depth=1000,
    )
    print(f"  Futures vs: {fut_snap['vs']}, bids: {len(fut_snap['bids'])}, asks: {len(fut_snap['asks'])}")
    assert len(fut_snap["bids"]) >= 500, f"Expected >=500 bids, got {len(fut_snap['bids'])}"

    # 2. Test REST Klines
    print("\n[3] Fetching Binance Historical Klines (1m, 15m, 1h)...")
    klines_1m = await fetch_binance_klines(symbol="BTCUSDT", timeframe="1m", limit=5)
    print(f"  1m Klines: {len(klines_1m)} candles; latest close = {klines_1m[-1]['close']}")
    assert len(klines_1m) == 5

    # 3. Test Live WebSocket Stream (Level 2 Depth + Trades)
    print("\n[4] Connecting to Binance Live WebSocket Stream (Depth + Trades)...")
    ob_engine = OrderBookEngine()
    book = ob_engine.ensure_book(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )

    trades_received = []
    depth_updates = []
    buffered_depth_events = []
    snapshot_applied = False
    processing_lock = asyncio.Lock()

    async def on_trade(t: NormalizedTradeEvent):
        trades_received.append(t)

    async def on_depth(prod, inst_id, event_name, payload, recv_ms):
        async with processing_lock:
            if not snapshot_applied:
                buffered_depth_events.append((prod, inst_id, event_name, payload, recv_ms))
                return
            outcome = ob_engine.apply_ws_event(
                instrument_id=inst_id,
                event_name=event_name,
                payload=payload,
                recv_ms=recv_ms,
            )
            depth_updates.append(outcome)

    ws_adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        on_trade_callback=on_trade,
        on_depth_callback=on_depth,
    )

    await ws_adapter.start()
    await ws_adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")

    # Fetch snapshot while buffering WS stream
    await asyncio.sleep(0.5)
    fresh_snap = await fetch_binance_orderbook_snapshot(
        symbol="BTCUSDT",
        product_type="SPOT",
        requested_depth=1000,
    )

    async with processing_lock:
        ob_engine.apply_rest_snapshot(
            instrument_id="BINANCE:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            provider_pair="BTCUSDT",
            tick_size=0.01,
            bids=fresh_snap["bids"],
            asks=fresh_snap["asks"],
            vs=fresh_snap["vs"],
            ts_ms=fresh_snap["ts"],
        )

        # Replay buffered events atomically before unlocking live stream
        for prod, inst_id, event_name, payload, recv_ms in buffered_depth_events:
            outcome = ob_engine.apply_ws_event(
                instrument_id=inst_id,
                event_name=event_name,
                payload=payload,
                recv_ms=recv_ms,
            )
            depth_updates.append(outcome)
        snapshot_applied = True

    # Collect for 4 seconds
    print("  Streaming live data for 4 seconds...")
    await asyncio.sleep(4.0)

    await ws_adapter.stop()

    print(f"  Received {len(trades_received)} live executed trades!")
    if trades_received:
        sample = trades_received[0]
        aggressor = "SELL" if sample.is_buyer_maker else "BUY"
        print(f"  Sample Trade: ID={sample.trade_id}, Price={sample.price}, Qty={sample.quantity}, Aggressor={aggressor}")

    print(f"  Received {len(depth_updates)} live Level 2 depth updates!")
    view = book.to_view(depth=50, aggregation_step=0)
    print(f"  OrderBook Status: {view['status']}, sequence={view['sequence']}, reason={book.sync_reason}")
    print(f"  Top Bid Level: {view['bids'][0] if view['bids'] else None}")
    print(f"  Top Ask Level: {view['asks'][0] if view['asks'] else None}")

    assert len(trades_received) > 0, "No live trades received!"
    assert len(depth_updates) > 0, "No live depth updates received!"
    assert view["status"] == "SYNCHRONIZED", f"Book not synchronized: {view['status']}"

    print("\n" + "=" * 60)
    print("ALL BINANCE VERIFICATION CHECKS PASSED WITH 100% SUCCESS!")
    print("=" * 60)


if __name__ == "__main__":
    asyncio.run(main())
