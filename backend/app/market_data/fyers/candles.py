"""Historical candle retrieval adapter for FYERS API v3.

Fetches high-depth historical and intraday candles via:
GET https://api-t1.fyers.in/data/history

Parameters:
- symbol: e.g., 'NSE:RELIANCE-EQ', 'NSE:NIFTY50-INDEX'
- resolution: '1', '5', '15', '60', '1D', etc.
- date_format: '1' (YYYY-MM-DD)
- range_from: 'YYYY-MM-DD'
- range_to: 'YYYY-MM-DD'
- cont_flag: '1'
"""

import asyncio
from datetime import datetime, timezone, timedelta
import logging
from typing import Dict, List, Optional, Any
import httpx

from .auth import FyersAuthManager

logger = logging.getLogger(__name__)

# Map timeframe string to FYERS resolution
TIMEFRAME_MAP = {
    "1m": "1",
    "2m": "2",
    "3m": "3",
    "5m": "5",
    "10m": "10",
    "15m": "15",
    "30m": "30",
    "1h": "60",
    "2h": "120",
    "4h": "240",
    "1d": "1D",
    "1D": "1D",
    "1w": "1W",
    "1W": "1W",
    "1M": "1M",
}


class FyersHistoricalCandles:
    """Retrieves historical candle data using FYERS API v3."""

    def __init__(self, auth_manager: FyersAuthManager):
        self._auth = auth_manager

    async def fetch_candles(
        self,
        symbol: str,
        timeframe: str = "1m",
        from_date: Optional[str] = None,
        to_date: Optional[str] = None,
        limit: int = 1000,
    ) -> List[Dict[str, Any]]:
        ok, token, err = await self._auth.get_valid_token()
        if not ok or not token:
            logger.warning("Cannot fetch FYERS candles: authentication failed (%s)", err)
            return []

        url = f"{self._auth.config.data_url.rstrip('/')}/history"
        res_code = TIMEFRAME_MAP.get(timeframe, "1")

        now = datetime.now(timezone.utc)
        if not to_date:
            to_date = now.strftime("%Y-%m-%d")
        if not from_date:
            # For intraday resolutions (<=60 mins), fetch last 30-60 days
            days_back = 300 if res_code in ("1D", "1W", "1M") else 60
            from_date = (now - timedelta(days=days_back)).strftime("%Y-%m-%d")

        # Normalize symbol for FYERS if needed
        fyers_symbol = symbol
        if not (symbol.startswith("NSE:") or symbol.startswith("BSE:")):
            # Standard heuristic
            if "NIFTY" in symbol or "SENSEX" in symbol or "BANK" in symbol:
                fyers_symbol = f"NSE:{symbol.replace(' ', '')}-INDEX"
            else:
                fyers_symbol = f"NSE:{symbol}-EQ"

        params = {
            "symbol": fyers_symbol,
            "resolution": res_code,
            "date_format": "1",
            "range_from": from_date,
            "range_to": to_date,
            "cont_flag": "1",
        }

        headers = self._auth.get_auth_headers()
        try:
            async with httpx.AsyncClient(timeout=self._auth.config.request_timeout_sec) as client:
                resp = await client.get(url, params=params, headers=headers)
                if resp.status_code == 401:
                    logger.info("FYERS 401 received while fetching candles, attempting token refresh...")
                    ref_ok, ref_token, _ = await self._auth.login()
                    if ref_ok and ref_token:
                        headers = self._auth.get_auth_headers()
                        retry_resp = await client.get(url, params=params, headers=headers)
                        if retry_resp.status_code != 200:
                            return []
                        return self._parse_candle_response(retry_resp.json())
                    return []

                if resp.status_code != 200:
                    logger.warning("FYERS candles returned status %d for %s", resp.status_code, fyers_symbol)
                    return []

                return self._parse_candle_response(resp.json())

        except Exception as exc:
            logger.exception("Error fetching candles from FYERS: %s", exc)
            return []

    def _parse_candle_response(self, data: Any) -> List[Dict[str, Any]]:
        """Parse FYERS candles format:
        [Epoch Timestamp (s), Open, High, Low, Close, Volume]
        """
        candles: List[Dict[str, Any]] = []
        if not isinstance(data, dict) or data.get("s") != "ok":
            return candles

        raw_candles = data.get("candles") or []
        if not isinstance(raw_candles, list):
            return candles

        for row in raw_candles:
            if not isinstance(row, list) or len(row) < 5:
                continue
            try:
                # FYERS timestamp is in seconds
                ts_ms = int(row[0]) * 1000
                o = float(row[1])
                h = float(row[2])
                l = float(row[3])
                c = float(row[4])
                v = float(row[5]) if len(row) > 5 else 0.0

                candles.append({
                    "open_time_ms": ts_ms,
                    "timestamp": ts_ms,
                    "open": o,
                    "high": h,
                    "low": l,
                    "close": c,
                    "volume": v,
                    "source": "fyers_rest",
                })
            except (ValueError, TypeError, IndexError):
                continue

        candles.sort(key=lambda c: c["timestamp"])
        return candles
