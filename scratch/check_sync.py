import os
import sqlite3
from datetime import datetime, timezone

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")

conn = sqlite3.connect(db_path)
cur = conn.cursor()

# Compare high and low across 15m aggregated vs 30m for Nov 20 to Nov 24
cur.execute("""
    SELECT 
        (c1.open_time_ms / 1800000) * 1800000 AS bucket_30m,
        min(c1.low), max(c1.high), count(*)
    FROM candles c1
    WHERE c1.instrument_id='BINANCE:FUTURES:BTCUSDT' AND c1.timeframe='15m'
      AND c1.open_time_ms >= 1795142400000 -- 2026-11-20
    GROUP BY bucket_30m
    ORDER BY bucket_30m ASC
""")
agg_15m = {r[0]: (r[1], r[2], r[3]) for r in cur.fetchall()}

cur.execute("""
    SELECT open_time_ms, low, high 
    FROM candles 
    WHERE instrument_id='BINANCE:FUTURES:BTCUSDT' AND timeframe='30m'
      AND open_time_ms >= 1795142400000
    ORDER BY open_time_ms ASC
""")
rows_30m = cur.fetchall()

mismatches = []
for r in rows_30m:
    t = r[0]
    low_30m, high_30m = r[1], r[2]
    if t in agg_15m:
        low_15m, high_15m, cnt = agg_15m[t]
        if abs(low_30m - low_15m) > 1.0 or abs(high_30m - high_15m) > 1.0:
            dt = datetime.fromtimestamp(t/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
            mismatches.append((dt, low_30m, low_15m, high_30m, high_15m, cnt))
    else:
        dt = datetime.fromtimestamp(t/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
        mismatches.append((dt, "Missing in 15m", "", "", "", 0))

print(f"Total 30m buckets checked: {len(rows_30m)}")
print(f"Total mismatches between 15m (aggregated) and 30m: {len(mismatches)}")
for m in mismatches[:10]:
    print(" ", m)
