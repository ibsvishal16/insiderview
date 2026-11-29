import os
import sqlite3
from datetime import datetime, timezone

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")

conn = sqlite3.connect(db_path)
cur = conn.cursor()

cur.execute("""
    SELECT timeframe, min(ingested_at), max(ingested_at), count(*) 
    FROM candles 
    WHERE instrument_id='BINANCE:FUTURES:BTCUSDT'
    GROUP BY timeframe
""")
print("Ingestion times per timeframe for BINANCE:FUTURES:BTCUSDT:")
for r in cur.fetchall():
    print(f"  {r[0]}: min={r[1]}, max={r[2]}, count={r[3]}")

# Let's inspect the ingested_at times for 15m candles specifically around 2026-11-23 12:00 to 2026-11-24 12:00
cur.execute("""
    SELECT open_time_ms, open, high, low, close, ingested_at, source 
    FROM candles 
    WHERE instrument_id='BINANCE:FUTURES:BTCUSDT' AND timeframe='15m'
      AND open_time_ms >= 1795435000000 AND open_time_ms <= 1795490000000
    ORDER BY open_time_ms ASC LIMIT 20
""")
rows = cur.fetchall()
print(f"\n15m candles around 2026-11-23 12:00 (first 20 rows):")
for r in rows:
    dt = datetime.fromtimestamp(r[0]/1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    print(f"  {dt} | H={r[2]} L={r[3]} | ingested_at={r[5]} | source={r[6]}")
