import os
import sqlite3
from datetime import datetime, timezone

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")

conn = sqlite3.connect(db_path)
cur = conn.cursor()

# 1795440000000 is around 2026-11-23 13:20
cur.execute("""
    SELECT instrument_id, timeframe, open_time_ms, open, high, low, close 
    FROM candles 
    WHERE instrument_id LIKE '%BTC%' 
      AND open_time_ms >= 1795435000000 AND open_time_ms <= 1795455000000
    ORDER BY open_time_ms ASC, timeframe ASC
""")
rows = cur.fetchall()
print(f"Candles between 2026-11-23 12:00 and 17:30 (total {len(rows)}):")
for r in rows:
    dt = datetime.fromtimestamp(r[2]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    print(f"  {r[0]} | {r[1]} | {dt} | O={r[3]} H={r[4]} L={r[5]} C={r[6]}")
