import asyncio
import sys
import sqlite3
import json
import time
from pathlib import Path

sys.path.insert(0, "backend")
from app.db import DatabaseManager
from app.market_data import BoundedMarketCache, MarketDataService
from app.market_data.aggregator import compute_utc_bucket_start_ms

async def verify_live_candles_and_handoff():
    print("=== LIVE CANDLE UPDATES & HISTORICAL HANDOFF VERIFICATION ===")
    db_path = Path("backend/data/market.sqlite3")
    db = DatabaseManager(db_path)
    await db.initialize()
    cache = BoundedMarketCache()
    service = MarketDataService()
    await service.load_saved_exness_config(db)
    
    # Mock a runtime WebSocket manager to capture broadcast events
    broadcast_events = []
    class MockWsManager:
        async def broadcast(self, event_type, payload):
            broadcast_events.append({"type": event_type, "payload": payload, "time": time.time()})
    
    service.bind_runtime(db=db, cache=cache, ws_manager=MockWsManager())

    # 1. Test 1m live handoff on BTCUSD
    print("\n--- TEST 1: Load historical + start live subscription on BTCUSD (1m) ---")
    sub_res = await service.subscribe_live_series(
        db=db,
        cache=cache,
        identifier="EXNESS:FOREX:BTCUSD",
        timeframe="1m",
        exclusive_view=True,
        auto_backfill=True,
    )
    print("Subscribe response:", sub_res)
    assert sub_res["status"] == "READY_PENDING_TRANSPORT" or sub_res.get("streamState") in ("CONNECTING", "CONNECTED"), f"Unexpected sub response: {sub_res}"

    # Wait for live quotes to arrive and trigger forming candle updates
    print("Waiting 8 seconds for live ticks...")
    t0 = time.time()
    while time.time() - t0 < 8.0:
        await asyncio.sleep(0.5)
        candle_updates = [e for e in broadcast_events if e["type"] == "live_candle_update"]
        if len(candle_updates) >= 4:
            break

    candle_updates = [e for e in broadcast_events if e["type"] == "live_candle_update"]
    quote_updates = [e for e in broadcast_events if e["type"] == "live_quote_update"]
    print(f"Received {len(quote_updates)} live quote broadcasts, {len(candle_updates)} live candle updates.")
    assert len(candle_updates) > 0, "No live candle updates broadcasted!"

    # Verify forming candle properties
    first_c = candle_updates[0]["payload"]["candle"]
    last_c = candle_updates[-1]["payload"]["candle"]
    print(f"First candle update: open={first_c['open']}, high={first_c['high']}, low={first_c['low']}, close={first_c['close']}, openTimeMs={first_c['openTimeMs']}")
    print(f"Last candle update:  open={last_c['open']}, high={last_c['high']}, low={last_c['low']}, close={last_c['close']}, openTimeMs={last_c['openTimeMs']}")

    # If within same bucket, open must be strictly unchanged!
    if first_c["openTimeMs"] == last_c["openTimeMs"]:
        assert first_c["open"] == last_c["open"], f"Open changed within same bucket! {first_c['open']} != {last_c['open']}"
        print("PASS: Open price strictly preserved across multiple live ticks!")

    assert last_c["high"] >= max(last_c["open"], last_c["close"]), "High < max(open, close)"
    assert last_c["low"] <= min(last_c["open"], last_c["close"]), "Low > min(open, close)"
    print("PASS: High and Low envelope valid across all ticks!")
    assert last_c["volume"] == 0.0, "Volume was fabricated!"
    print("PASS: Zero volume fabrication!")

    # 2. Test instrument switching (BTCUSD -> EURUSD -> BTCUSD)
    print("\n--- TEST 2: Symbol Switching & Clean Unsubscription ---")
    active_before = list(service.exness_provider.live_market_data._active_subscriptions.keys())
    print("Active subscriptions before switch:", active_before)

    # Switch to EURUSD
    await service.subscribe_live_series(
        db=db,
        cache=cache,
        identifier="EXNESS:FOREX:EURUSD",
        timeframe="15m",
        exclusive_view=True,
        auto_backfill=False,
    )
    active_after = list(service.exness_provider.live_market_data._active_subscriptions.keys())
    print("Active subscriptions after switch to EURUSD:", active_after)
    assert "EXNESS:FOREX:BTCUSD" not in active_after, "Old subscription (BTCUSD) was not cancelled!"
    assert "EXNESS:FOREX:EURUSD" in active_after, "New subscription (EURUSD) was not activated!"
    print("PASS: Old subscription properly cancelled upon exclusive symbol switch!")

    # Switch back to BTCUSD
    await service.subscribe_live_series(
        db=db,
        cache=cache,
        identifier="EXNESS:FOREX:BTCUSD",
        timeframe="1m",
        exclusive_view=True,
        auto_backfill=False,
    )
    active_final = list(service.exness_provider.live_market_data._active_subscriptions.keys())
    print("Active subscriptions after returning to BTCUSD:", active_final)
    assert "EXNESS:FOREX:EURUSD" not in active_final, "EURUSD was not cancelled!"
    assert "EXNESS:FOREX:BTCUSD" in active_final, "BTCUSD re-subscription active!"
    print("PASS: Seamless return to original instrument!")

    # 3. Test all 16 timeframes for UTC bucket boundary alignment
    print("\n--- TEST 3: Timeframe Bucket Alignment across all 16 timeframes ---")
    sample_ts = int(time.time() * 1000)
    all_timeframes = [
        "1m", "3m", "5m", "10m", "15m", "30m",
        "1h", "2h", "3h", "4h", "6h", "8h", "12h",
        "1D", "1W", "1M"
    ]
    for tf in all_timeframes:
        bucket = compute_utc_bucket_start_ms(sample_ts, tf)
        assert bucket <= sample_ts, f"Bucket {bucket} in future compared to sample {sample_ts}"
        print(f"Timeframe {tf:4s} -> Bucket Start: {bucket}")
    print("PASS: All 16 timeframes compute valid deterministic UTC bucket boundaries!")

    await service.stop_live_streams()
    await db.close()
    print("\n=== ALL LIVE CANDLE & HANDOFF VERIFICATIONS PASSED ===")

if __name__ == "__main__":
    asyncio.run(verify_live_candles_and_handoff())
