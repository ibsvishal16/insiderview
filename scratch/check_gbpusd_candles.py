import os
import sqlite3
from datetime import datetime, timezone

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")

conn = sqlite3.connect(db_path)
cur = conn.cursor()

cur.execute("""
    SELECT instrument_id, timeframe, open_time_ms, open, high, low, close, ingested_at, source 
    FROM candles 
    WHERE instrument_id LIKE '%GBPUSD%' OR symbol LIKE '%GBPUSD%'
    ORDER BY open_time_ms DESC LIMIT 10
""")
rows = cur.fetchall()
print(f"Latest 10 GBPUSD candles in {db_path}:")
for r in reversed(rows):
    dt = datetime.fromtimestamp(r[2]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    print(f"  {r[0]} | {r[1]} | {dt} | O={r[3]} H={r[4]} L={r[5]} C={r[6]} | ingested={r[7]} | src={r[8]}")
