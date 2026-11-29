import asyncio
import sys
import sqlite3
import json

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

async def test_all_symbols():
    priority = ["EURUSD", "GBPUSD", "USDJPY", "XAUUSD", "XAGUSD", "USOIL", "BTCUSD"]
    quotes = {}

    async def on_quote(q):
        quotes.setdefault(q.symbol, []).append(q)
        print(f"[LIVE QUOTE] {q.symbol} bid={q.bid} ask={q.ask} mid={q.mid} ts={q.timestamp_ms}")

    live = ExnessLiveMarketData(config=cfg, auth_service=auth, on_quote_callback=on_quote)
    for s in priority:
        await live.subscribe(instrument_id=f"EXNESS:FOREX:{s}", timeframe="1m")

    print(f"Subscribed to {len(priority)} priority instruments. Listening for 8 seconds...")
    for i in range(8):
        await asyncio.sleep(1)
        st = live.get_status()
        print(f"Sec {i+1}: WS State={st.state}, Total Quotes={st.quoteCount}")

    await live.stop()
    print("\n--- RESULTS ---")
    for s in priority:
        count = len(quotes.get(s, []))
        print(f"{s:10s} -> {count:4d} quotes received")

if __name__ == "__main__":
    asyncio.run(test_all_symbols())
