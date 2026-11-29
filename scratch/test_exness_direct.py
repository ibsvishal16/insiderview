import asyncio
import os
import sqlite3
import json
import websockets
import sys

sys.path.insert(0, "backend")
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.auth import ExnessAuthenticationService

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")
conn = sqlite3.connect(db_path)
cur = conn.cursor()
cur.execute("SELECT value_json FROM settings WHERE key = 'exness_config'")
raw = json.loads(cur.fetchone()[0])
conn.close()

cfg = ExnessConfig(**raw)
auth = ExnessAuthenticationService(cfg)

async def test_ws_direct():
    headers = auth.build_signed_headers(
        method="GET",
        path=f"/v1/server-events/accounts/{cfg.account_id}/ws/ticks",
    )
    print("Connecting to:", cfg.ws_url)
    print("With headers:", {k: (v[:10] + '...' if len(v) > 20 else v) for k, v in headers.items()})

    try:
        async with websockets.connect(
            cfg.ws_url,
            additional_headers=headers,
            ping_interval=20,
            ping_timeout=10,
        ) as ws:
            print("Connected successfully!")
            
            # Send subscription for GBPUSD
            sub_msg = {
                "id": "test-1",
                "subscribe": {
                    "event": "ticks",
                    "instruments": ["GBPUSD"],
                },
            }
            print("Sending:", json.dumps(sub_msg))
            await ws.send(json.dumps(sub_msg))

            # Also try alternative subscribe formats just in case
            # Listen for 10 seconds for any incoming messages
            end_time = asyncio.get_event_loop().time() + 10.0
            while asyncio.get_event_loop().time() < end_time:
                try:
                    msg = await asyncio.wait_for(ws.recv(), timeout=2.0)
                    print("RECEIVED RAW MSG:", msg)
                except asyncio.TimeoutError:
                    print("Waiting for messages...")
    except Exception as e:
        print("WS ERROR:", e)

if __name__ == "__main__":
    asyncio.run(test_ws_direct())
