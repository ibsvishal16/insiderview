import asyncio
import sys
import sqlite3
import json
import time

sys.path.insert(0, "backend")
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.candles import ExnessHistoricalCandles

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
hist = ExnessHistoricalCandles(config=cfg, auth_service=auth)

async def check_last_rest_candle():
    res = await hist.retrieve_candles(instrument_id="EXNESS:FOREX:BTCUSD", symbol="BTCUSD", timeframe="1m", limit=5)
    bars = res.get("bars", [])
    now_ms = int(time.time() * 1000)
    print(f"Now ms: {now_ms}")
    for b in bars:
        diff_sec = (now_ms - b.open_time_ms) / 1000
        print(f"Bar openTimeMs={b.open_time_ms} ({diff_sec:.1f}s ago) o={b.open} h={b.high} l={b.low} c={b.close}")

if __name__ == "__main__":
    asyncio.run(check_last_rest_candle())
