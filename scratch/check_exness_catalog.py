import os
import sqlite3

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")

conn = sqlite3.connect(db_path)
cur = conn.cursor()

cur.execute("""
    SELECT id, symbol, provider_symbol, provider_pair, data_provider 
    FROM instruments 
    WHERE data_provider LIKE '%EXNESS%' OR id LIKE '%EXNESS%'
    LIMIT 30
""")
rows = cur.fetchall()
print(f"Exness instruments in DB (total {len(rows)} sample):")
for r in rows:
    print(" ", r)
