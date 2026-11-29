import os
import sqlite3
from datetime import datetime, timezone

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")

conn = sqlite3.connect(db_path)
cur = conn.cursor()

cur.execute("""
    SELECT instrument_id, timeframe, open_time_ms, open, high, low, close 
    FROM candles 
    WHERE instrument_id='BINANCE:FUTURES:BTCUSDT'
      AND open_time_ms >= 1795438800000 AND open_time_ms <= 1795453200000
      AND timeframe IN ('15m', '30m')
    ORDER BY open_time_ms ASC, timeframe ASC
""")
rows = cur.fetchall()
print(f"BINANCE:FUTURES:BTCUSDT 15m and 30m candles between 13:00 and 17:00 UTC:")
for r in rows:
    dt = datetime.fromtimestamp(r[2]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    print(f"  {r[1]} | {dt} | O={r[3]} H={r[4]} L={r[5]} C={r[6]}")
