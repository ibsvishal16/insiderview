import os
import sqlite3
import json

appdata = os.environ.get("APPDATA")
db_path = os.path.join(appdata, "InsiderviewDesktop", "data", "market.sqlite3")

conn = sqlite3.connect(db_path)
cur = conn.cursor()

cur.execute("SELECT key, value_json FROM settings WHERE key LIKE '%exness%'")
rows = cur.fetchall()
print(f"Exness settings in {db_path}:")
for r in rows:
    try:
        val = json.loads(r[1])
        # Mask api_secret for security
        if "api_secret" in val and val["api_secret"]:
            val["api_secret"] = val["api_secret"][:3] + "..." + val["api_secret"][-3:]
        print(f"  {r[0]}: {val}")
    except Exception:
        print(f"  {r[0]}: {r[1]}")
