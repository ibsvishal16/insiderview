import asyncio
import os
import sqlite3
import json
import sys

sys.path.insert(0, "backend")
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.live import ExnessLiveMarketData

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")
conn = sqlite3.connect(db_path)
cur = conn.cursor()
cur.execute("SELECT value_json FROM settings WHERE key = 'exness_config'")
raw = json.loads(cur.fetchone()[0])
conn.close()

cfg = ExnessConfig(**raw)
auth = ExnessAuthenticationService(cfg)

async def run():
    print("Testing Exness connection with config:", cfg.model_dump(exclude={'api_secret'}))
    received_raw = []

    async def on_quote(q):
        print(f"-> QUOTE: {q.symbol} bid={q.bid} ask={q.ask} mid={q.mid}")

    async def on_stale(ev):
        print(f"-> STALE EVENT: {ev}")

    async def on_state(state, err):
        print(f"-> STATE CHANGE: {state} (err={err})")

    live = ExnessLiveMarketData(
        config=cfg,
        auth_service=auth,
        on_quote_callback=on_quote,
        on_stale_callback=on_stale,
        on_state_change_callback=on_state,
    )

    # Subscribe to EURUSD and BTCUSD
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")
    await live.subscribe(instrument_id="EXNESS:FOREX:BTCUSD", timeframe="1m")

    for i in range(12):
        await asyncio.sleep(1)
        st = live.get_status()
        print(f"[{i+1}s] State={st.state}, Quotes={st.quoteCount}, Drops={st.droppedMessagesCount}, Subscriptions={st.activeSubscriptions}")

    await live.stop()

if __name__ == "__main__":
    asyncio.run(run())
