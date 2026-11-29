import asyncio
import sys
import sqlite3
import json
import time
from datetime import datetime, timezone

sys.path.insert(0, "backend")
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.candles import ExnessHistoricalCandles
from app.market_data.exness.catalog import ALL_EXNESS_INSTRUMENTS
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
hist = ExnessHistoricalCandles(config=cfg, auth_service=auth)

async def verify_instruments():
    print(f"=== TESTING ALL {len(ALL_EXNESS_INSTRUMENTS)} APPROVED INSTRUMENTS ===")
    results = []

    for inst in ALL_EXNESS_INSTRUMENTS:
        sym = inst["symbol"]
        inst_id = f"EXNESS:FOREX:{sym}"
        res = await hist.retrieve_candles(instrument_id=inst_id, symbol=sym, timeframe="1m", limit=2)
        bars = res.get("bars") or []
        err = res.get("error")
        code = res.get("errorCode")
        
        last_bar = bars[-1] if bars else None
        last_ts = last_bar.open_time_ms if last_bar else None
        last_close = last_bar.close if last_bar else None
        
        valid_ohlc = False
        if last_bar:
            valid_ohlc = (
                last_bar.high >= max(last_bar.open, last_bar.close) and
                last_bar.low <= min(last_bar.open, last_bar.close) and
                last_bar.open > 0 and last_bar.close > 0
            )
            
        results.append({
            "symbol": sym,
            "count": len(bars),
            "last_ts": last_ts,
            "last_close": last_close,
            "valid_ohlc": valid_ohlc,
            "error": err,
            "code": code,
        })
        print(f"{sym:8s} | count={len(bars):2d} | last_ts={last_ts} | close={last_close} | valid_ohlc={valid_ohlc} | err={err}")
        await asyncio.sleep(0.12)  # Rate shield

    success_count = sum(1 for r in results if r["count"] > 0)
    print(f"\nSummary: {success_count}/{len(ALL_EXNESS_INSTRUMENTS)} instruments returned valid historical data.")

if __name__ == "__main__":
    asyncio.run(verify_instruments())
