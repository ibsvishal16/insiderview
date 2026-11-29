import asyncio
import os
import sys

sys.path.insert(0, os.path.abspath("backend"))

from app.db import DatabaseManager
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.provider import ExnessProvider
from app.market_data.exness.normalizer import ExnessDataNormalizer

async def main():
    db_path = "backend/data/insiderview.db"
    print(f"Connecting to {db_path}...")
    db = DatabaseManager(db_path)
    await db.initialize()
    
    insts = await db.list_instruments(active_only=True)
    print(f"Total active instruments in DB: {len(insts)}")
    
    forex = [i for i in insts if i.get("dataProvider") == "EXNESS_API" or i.get("productType") == "FOREX"]
    print(f"Total Forex instruments: {len(forex)}")
    for f in forex[:5]:
        print(f" - {f.get('id')} | symbol: {f.get('symbol')} | provider: {f.get('dataProvider')} | type: {f.get('productType')}")

    binance = [i for i in insts if i.get("dataProvider") == "BINANCE"]
    print(f"Total Binance instruments: {len(binance)}")
    for b in binance[:5]:
        print(f" - {b.get('id')} | symbol: {b.get('symbol')} | type: {b.get('productType')}")

    coindcx = [i for i in insts if i.get("dataProvider") == "COINDCX"]
    print(f"Total CoinDCX instruments: {len(coindcx)}")
    for c in coindcx[:5]:
        print(f" - {c.get('id')} | symbol: {c.get('symbol')} | type: {c.get('productType')}")

    # Check exness config in DB
    setting = await db.get_setting("exness_config")
    print("Exness config in DB:", setting)

    await db.close()

if __name__ == "__main__":
    asyncio.run(main())
