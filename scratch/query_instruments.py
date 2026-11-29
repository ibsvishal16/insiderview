import sqlite3

conn = sqlite3.connect('backend/data/market.sqlite3')
cur = conn.cursor()
cur.execute("SELECT id, symbol, data_provider, product_type, provider_pair FROM instruments WHERE symbol LIKE '%AAVE%' OR symbol LIKE '%BTC%' OR data_provider='EXNESS_API'")
for r in cur.fetchall():
    print(r)
