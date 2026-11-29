import os
import sqlite3
from datetime import datetime, timezone

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")
print("Connecting to:", db_path)

conn = sqlite3.connect(db_path)
cur = conn.cursor()

cur.execute("SELECT DISTINCT instrument_id, timeframe, count(*) FROM candles GROUP BY instrument_id, timeframe")
rows = cur.fetchall()
print("Candle counts per instrument/timeframe:")
for r in rows:
    print(" ", r)

for tf in ["15m", "30m"]:
    cur.execute("""
        SELECT open_time_ms, open, high, low, close, volume 
        FROM candles 
        WHERE instrument_id LIKE '%BTC%' AND timeframe=? 
        ORDER BY open_time_ms DESC LIMIT 10
    """, (tf,))
    recent = cur.fetchall()
    print(f"\nRecent {tf} candles:")
    for c in reversed(recent):
        dt = datetime.fromtimestamp(c[0]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
        print(f"  {dt} (ms={c[0]}): O={c[1]}, H={c[2]}, L={c[3]}, C={c[4]}, V={c[5]}")

    # Check max high around 2026-11-23 to 2026-11-24
    cur.execute("""
        SELECT open_time_ms, open, high, low, close 
        FROM candles 
        WHERE instrument_id LIKE '%BTC%' AND timeframe=? AND high > 63000
    """, (tf,))
    spikes = cur.fetchall()
    print(f"\nSpikes > 63000 in {tf}:")
    for s in spikes:
        dt = datetime.fromtimestamp(s[0]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
        print(f"  {dt} (ms={s[0]}): O={s[1]}, H={s[2]}, L={s[3]}, C={s[4]}")
