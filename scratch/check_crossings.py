import os
import sqlite3
from datetime import datetime, timezone

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")

conn = sqlite3.connect(db_path)
cur = conn.cursor()

cur.execute("""
    SELECT open_time_ms, open, high, low, close 
    FROM candles 
    WHERE instrument_id='BINANCE:FUTURES:BTCUSDT' AND timeframe='15m'
      AND low <= 59800 AND high >= 59700
    ORDER BY open_time_ms ASC
""")
rows = cur.fetchall()
print(f"15m candles crossing 59750 (total {len(rows)}):")
for r in rows:
    dt = datetime.fromtimestamp(r[0]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    print(f"  {dt} (ms={r[0]}): O={r[1]} H={r[2]} L={r[3]} C={r[4]}")
