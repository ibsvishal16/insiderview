import asyncio
import sys
import sqlite3
import json
import time

sys.path.insert(0, "backend")
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.live import ExnessLiveMarketData

conn = sqlite3.connect("backend/data/market.sqlite3")
cur = conn.cursor()
cur.execute("SELECT value_json FROM settings WHERE key = 'exness_config'")
raw = json.loads(cur.fetchone()[0])
conn.close()

cfg = ExnessConfig(
    enabled=raw["enabled"],
    account_id=raw["account_id"],
    api_key=raw["api_key"],
    api_secret=raw["api_secret"],
    rest_base_url=raw["rest_base_url"],
    ws_url=raw["ws_url"],
)
auth = ExnessAuthenticationService(cfg)

async def test_live_bid_ask():
    print("=== EXNESS LIVE BID/ASK STREAM VERIFICATION ===")
    quotes = []

    async def on_quote(q):
        quotes.append(q)

    live = ExnessLiveMarketData(config=cfg, auth_service=auth, on_quote_callback=on_quote)
    await live.subscribe(instrument_id="EXNESS:FOREX:BTCUSD", timeframe="1m")

    # Record 10 seconds of live ticks
    t_start = time.time()
    while time.time() - t_start < 10.0 and len(quotes) < 15:
        await asyncio.sleep(0.5)

    await live.stop()
    duration = time.time() - t_start

    print(f"Collected {len(quotes)} live quotes in {duration:.2f} seconds.")
    assert len(quotes) > 0, "No live quotes received from Exness WebSocket!"

    all_bid_le_ask = True
    valid_ts = True
    now_ms = int(time.time() * 1000)

    for i, q in enumerate(quotes):
        if q.bid > q.ask:
            all_bid_le_ask = False
            print(f"ERROR: Bid > Ask at tick {i}: bid={q.bid}, ask={q.ask}")
        diff_ms = abs(now_ms - q.timestamp_ms)
        if diff_ms > 60_000:
            valid_ts = False
            print(f"ERROR: Stale timestamp at tick {i}: ts={q.timestamp_ms}, now={now_ms}, diff={diff_ms}ms")

    freq = len(quotes) / duration
    first_q = quotes[0]
    last_q = quotes[-1]
    
    print(f"Initial quote: symbol={first_q.symbol}, bid={first_q.bid}, ask={first_q.ask}, spread={first_q.spread:.2f}")
    print(f"Last quote:    symbol={last_q.symbol}, bid={last_q.bid}, ask={last_q.ask}, spread={last_q.spread:.2f}")
    print(f"Bid <= Ask condition across all quotes: {all_bid_le_ask}")
    print(f"Timestamp freshness (< 60s from clock): {valid_ts}")
    print(f"Quote update frequency: {freq:.2f} quotes/sec")
    print(f"Symbol mapping: {first_q.instrument_id} -> {first_q.symbol}")
    
    return {
        "count": len(quotes),
        "duration": duration,
        "freq": freq,
        "all_bid_le_ask": all_bid_le_ask,
        "valid_ts": valid_ts,
        "sample": {
            "symbol": first_q.symbol,
            "bid": first_q.bid,
            "ask": first_q.ask,
            "spread": first_q.spread,
            "ts": first_q.timestamp_ms,
        }
    }

if __name__ == "__main__":
    res = asyncio.run(test_live_bid_ask())
    print("\nVerification result:", json.dumps(res, indent=2))
