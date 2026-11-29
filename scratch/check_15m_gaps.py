import os
import sqlite3
from datetime import datetime, timezone

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")

conn = sqlite3.connect(db_path)
cur = conn.cursor()

# Check total 15m candles in DB for BINANCE:FUTURES:BTCUSDT
cur.execute("""
    SELECT count(*), min(open_time_ms), max(open_time_ms) 
    FROM candles 
    WHERE instrument_id='BINANCE:FUTURES:BTCUSDT' AND timeframe='15m'
""")
print("Total 15m candles in DB:", cur.fetchall())

# Check for any missing candles or large time jumps in 15m
cur.execute("""
    SELECT open_time_ms 
    FROM candles 
    WHERE instrument_id='BINANCE:FUTURES:BTCUSDT' AND timeframe='15m'
    ORDER BY open_time_ms ASC
""")
times = [r[0] for r in cur.fetchall()]
gaps = []
for i in range(1, len(times)):
    diff = times[i] - times[i-1]
    if diff != 15 * 60 * 1000:
        dt1 = datetime.fromtimestamp(times[i-1]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
        dt2 = datetime.fromtimestamp(times[i]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
        gaps.append((dt1, dt2, diff / 60000))

print(f"\nGaps in 15m candles (total {len(gaps)}):")
for g in gaps:
    print(f"  Gap from {g[0]} to {g[1]} ({g[2]} minutes / {g[2]/15} bars)")
