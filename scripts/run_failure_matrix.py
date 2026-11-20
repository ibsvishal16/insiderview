"""Exness Universal Candle Engine - Phase 1 Failure Matrix Runner."""

import asyncio
import json
import sqlite3
import sys
import time
from urllib.parse import urlencode
from datetime import datetime, timezone

import httpx

sys.path.insert(0, "backend")
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.normalizer import ExnessDataNormalizer

# Read config from active DB
conn = sqlite3.connect(r"backend/data/market.sqlite3")
cur = conn.cursor()
cur.execute("SELECT value_json FROM settings WHERE key = 'exness_config'")
raw = json.loads(cur.fetchone()[0])
conn.close()

cfg = ExnessConfig(
    enabled=raw["enabled"],
    account_id=raw["account_id"],
    api_key=raw["api_key"],
    api_secret=raw["api_secret"],
    rest_base_url=raw["rest_base_url"],
    ws_url=raw["ws_url"],
    symbol_suffix=raw.get("symbol_suffix", ""),
)
auth = ExnessAuthenticationService(cfg)

TEST_INSTRUMENTS = [
    # Core Forex / Commodities / Crypto
    "EURUSD", "GBPUSD", "USDJPY", "XAUUSD", "XAGUSD", "USOIL", "BTCUSD",
    # Configured US Stocks
    "AAPL", "AMZN", "NVDA", "BAC", "BEKE", "BMY", "C", "CSCO", "CSX", "CVS",
    "F", "FTNT", "INTC", "JD", "KO", "LI", "MDLZ", "MMM", "MO", "NIO", "NKE",
    # Configured Indices
    "US30", "USTEC", "DE30", "UK100", "AUS200", "HK50", "JP225", "SPX500", "SX5E", "FR40"
]

TEST_TIMEFRAMES = [
    "1m", "3m", "5m", "10m", "15m", "30m",
    "1h", "2h", "3h", "4h", "6h", "8h", "12h",
    "1D", "1W", "1M"
]

# Official Exness API native mapping
EXNESS_NATIVE_MAP = {
    "1m": "M1",
    "3m": "M3",
    "5m": "M5",
    "10m": "M10",
    "15m": "M15",
    "30m": "M30",
    "1h": "H1",
    "2h": "H2",
    "4h": "H4",
    "1D": "D1",
    "1W": "W1",
    "1M": "MN",
}

async def run_matrix():
    client = httpx.AsyncClient(timeout=15.0)
    matrix_results = []
    
    print(f"Starting Failure Matrix audit across {len(TEST_INSTRUMENTS)} instruments and {len(TEST_TIMEFRAMES)} timeframes...", flush=True)

    # First, let's test instrument availability for all instruments on H1
    instrument_support = {}
    print("\n--- Phase 1.1: Testing Instrument Availability on Exness API (H1 native) ---", flush=True)
    for sym in TEST_INSTRUMENTS:
        params = {
            "count": -5,
            "from": "2026-11-14T00:00:00Z",
            "instrument": sym,
            "price_type": "bid",
            "timeframe": "H1",
        }
        sorted_q = urlencode(sorted(params.items()))
        path = f"/v1/market-data/accounts/{cfg.account_id}/candles?{sorted_q}"
        headers = auth.build_signed_headers(method="GET", path=path)
        url = f"{cfg.rest_base_url}{path}"
        
        status_code = None
        err_code = None
        candle_count = 0
        raw_resp = ""
        
        for attempt in range(4):
            try:
                resp = await client.get(url, headers=headers)
                status_code = resp.status_code
                if status_code == 429:
                    retry_sec = float(resp.headers.get("retry-after") or 2.0)
                    await asyncio.sleep(retry_sec * (attempt + 1))
                    headers = auth.build_signed_headers(method="GET", path=path)
                    continue
                raw_resp = resp.text
                if status_code == 200:
                    data = resp.json()
                    candles = data.get("candles") if isinstance(data, dict) else data
                    candle_count = len(candles) if isinstance(candles, list) else 0
                else:
                    try:
                        err_payload = resp.json()
                        err_code = err_payload.get("code") or err_payload.get("error_message")
                    except Exception:
                        err_code = f"HTTP_{status_code}"
                break
            except Exception as e:
                err_code = str(e)
                break
        
        is_supported = status_code == 200 and candle_count > 0
        instrument_support[sym] = {
            "statusCode": status_code,
            "errorCode": err_code,
            "candleCount": candle_count,
            "supported": is_supported,
            "raw": raw_resp[:100]
        }
        print(f"[{sym:8s}] HTTP {status_code} | Err: {err_code} | Count: {candle_count} | Supported: {is_supported}", flush=True)
        await asyncio.sleep(0.15)

    print("\n--- Phase 1.2: Testing All Timeframes for Representative Instruments ---", flush=True)
    # Test all timeframes for representative instruments:
    # Supported: EURUSD, GBPUSD, USDJPY, XAUUSD, XAGUSD, USOIL, BTCUSD
    # Unsupported (Stocks & Indices): AAPL, NVDA, US30, USTEC
    detailed_test_instruments = [
        "EURUSD", "GBPUSD", "USDJPY", "XAUUSD", "XAGUSD", "USOIL", "BTCUSD",
        "AAPL", "NVDA", "US30", "USTEC"
    ]

    for sym in detailed_test_instruments:
        for tf in TEST_TIMEFRAMES:
            native_exness_code = EXNESS_NATIVE_MAP.get(tf)
            is_natively_supported = native_exness_code is not None
            exness_tf_sent = native_exness_code or tf

            params = {
                "count": -5,
                "from": "2026-11-14T00:00:00Z",
                "instrument": sym,
                "price_type": "bid",
                "timeframe": exness_tf_sent,
            }
            sorted_q = urlencode(sorted(params.items()))
            path = f"/v1/market-data/accounts/{cfg.account_id}/candles?{sorted_q}"
            headers = auth.build_signed_headers(method="GET", path=path)
            url = f"{cfg.rest_base_url}{path}"

            status_code = None
            err_code = None
            candle_count = 0
            first_ts = None
            last_ts = None
            norm_ok = False

            for attempt in range(4):
                try:
                    resp = await client.get(url, headers=headers)
                    status_code = resp.status_code
                    if status_code == 429:
                        retry_sec = float(resp.headers.get("retry-after") or 2.0)
                        await asyncio.sleep(retry_sec * (attempt + 1))
                        headers = auth.build_signed_headers(method="GET", path=path)
                        continue
                    if status_code == 200:
                        data = resp.json()
                        candles = data.get("candles") if isinstance(data, dict) else data
                        if isinstance(candles, list) and candles:
                            candle_count = len(candles)
                            first_ts = candles[0].get("time")
                            last_ts = candles[-1].get("time")
                            try:
                                bar = ExnessDataNormalizer.normalize_historical_bar(
                                    candles[0],
                                    instrument_id=f"EXNESS:FOREX:{sym}",
                                    symbol=sym,
                                    timeframe=tf
                                )
                                norm_ok = True
                            except Exception:
                                norm_ok = False
                    else:
                        try:
                            err_payload = resp.json()
                            err_code = err_payload.get("code") or err_payload.get("error_message")
                        except Exception:
                            err_code = f"HTTP_{status_code}"
                    break
                except Exception as e:
                    err_code = str(e)
                    break

            result_entry = {
                "instrument": sym,
                "requestedTimeframe": tf,
                "nativeExnessCode": native_exness_code,
                "timeframeSent": exness_tf_sent,
                "isNative": is_natively_supported,
                "httpStatus": status_code,
                "businessErrorCode": err_code,
                "candleCount": candle_count,
                "firstTimestamp": first_ts,
                "lastTimestamp": last_ts,
                "normalizationOk": norm_ok,
                "cacheResult": "CACHED" if candle_count > 0 else "SKIPPED",
                "frontendRender": "RENDERED" if (candle_count > 0 and norm_ok) else "BLANK",
            }
            matrix_results.append(result_entry)
            print(f"[{sym:7s} | {tf:3s}] Sent: {exness_tf_sent:3s} -> HTTP {status_code} | Err: {str(err_code):10s} | Cnt: {candle_count:2d} | Render: {result_entry['frontendRender']}", flush=True)
            await asyncio.sleep(0.12)

    await client.aclose()

    output = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "account_id": cfg.account_id,
        "instrument_support": instrument_support,
        "matrix_results": matrix_results,
    }
    with open("scripts/failure_matrix.json", "w", encoding="utf-8") as f:
        json.dump(output, f, indent=2)
    print("\nSaved full failure matrix to scripts/failure_matrix.json", flush=True)

if __name__ == "__main__":
    asyncio.run(run_matrix())
