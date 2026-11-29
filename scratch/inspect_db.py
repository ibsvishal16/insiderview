import sqlite3
import glob

for db_path in ['backend/insiderview.db', 'backend/data/insiderview.db', 'backend/app.db']:
    try:
        conn = sqlite3.connect(db_path)
        cur = conn.cursor()
        cur.execute("SELECT name FROM sqlite_master WHERE type='table';")
        tables = [r[0] for r in cur.fetchall()]
        print(db_path, "tables:", tables)
        for t in tables:
            if 'candle' in t.lower() or 'kline' in t.lower():
                cur.execute(f"SELECT count(*) FROM {t}")
                cnt = cur.fetchone()[0]
                print(f"  {t}: {cnt} rows")
                cur.execute(f"SELECT DISTINCT instrument_id, timeframe FROM {t} LIMIT 10")
                print("    sample:", cur.fetchall())
    except Exception as e:
        print(db_path, e)
