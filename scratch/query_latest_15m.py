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
      AND timeframe='15m'
    ORDER BY open_time_ms DESC LIMIT 20
""")
rows = cur.fetchall()
print(f"BINANCE:FUTURES:BTCUSDT latest 20 15m candles:")
for r in reversed(rows):
    dt = datetime.fromtimestamp(r[2]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    print(f"  {dt} (ms={r[2]}) | O={r[3]} H={r[4]} L={r[5]} C={r[6]}")
