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
from dataclasses import dataclass
from datetime import datetime, timezone, timedelta
import logging
import time
from typing import Dict, List, Optional, Any, Tuple
import httpx

from app.db import CandleInput, parse_timeframe
from app.market_data.aggregator import aggregate_candles
from .auth import FyersAuthManager
from .symbols import normalize_fyers_symbol

logger = logging.getLogger(__name__)
IST = timezone(timedelta(hours=5, minutes=30))

# Exact native FYERS v3 /data/history resolution codes
TIMEFRAME_MAP: Dict[str, str] = {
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

_CANONICAL_NATIVE_TF: Dict[str, str] = {
    "1m": "1m",
    "2m": "2m",
    "3m": "3m",
    "5m": "5m",
    "10m": "10m",
    "15m": "15m",
    "30m": "30m",
    "1h": "1h",
    "2h": "2h",
    "4h": "4h",
    "1d": "1D",
    "1D": "1D",
    "1w": "1W",
    "1W": "1W",
    "1M": "1M",
}


@dataclass(frozen=True)
class FyersTimeframeCapability:
    requested_timeframe: str
    is_native: bool
    resolution: str
    source_timeframe: str


def resolve_fyers_timeframe_capability(timeframe: str) -> FyersTimeframeCapability:
    """Resolve FYERS native API resolution or exact lower native source timeframe for aggregation."""
    tf = str(timeframe or "1m").strip()
    if tf in TIMEFRAME_MAP:
        canonical = _CANONICAL_NATIVE_TF.get(tf, tf)
        return FyersTimeframeCapability(
            requested_timeframe=tf,
            is_native=True,
            resolution=TIMEFRAME_MAP[tf],
            source_timeframe=canonical,
        )

    try:
        count, unit = parse_timeframe(tf)
    except ValueError:
        return FyersTimeframeCapability(
            requested_timeframe=tf,
            is_native=False,
            resolution="1",
            source_timeframe="1m",
        )

    if unit == "s":
        return FyersTimeframeCapability(tf, False, "1", "1m")
    if unit == "m":
        for div in (30, 15, 10, 5, 3, 2, 1):
            if count % div == 0:
                src = f"{div}m"
                return FyersTimeframeCapability(tf, False, TIMEFRAME_MAP[src], src)
        return FyersTimeframeCapability(tf, False, "1", "1m")
    if unit == "h":
        # 3h, 6h, 8h, 12h, etc. aggregate cleanly from uniform 1h native bars
        return FyersTimeframeCapability(tf, False, "60", "1h")
    if unit == "D":
        return FyersTimeframeCapability(tf, False, "1D", "1D")
    if unit == "W":
        return FyersTimeframeCapability(tf, False, "1W", "1W")
    if unit == "M":
        return FyersTimeframeCapability(tf, False, "1M", "1M")

    return FyersTimeframeCapability(tf, False, "1D", "1D")


class FyersHistoricalCandles:
    """Retrieves historical candle data using FYERS API v3."""

    def __init__(self, auth_manager: FyersAuthManager):
        self._auth = auth_manager
        self._last_error: Optional[str] = None
        self._cooldown_until_monotonic: float = 0.0
        self._cooldown_reason: Optional[str] = None
        self._inflight_fetches: Dict[Tuple[str, str, str, str], asyncio.Task[List[Dict[str, Any]]]] = {}

    @property
    def last_error(self) -> Optional[str]:
        return self._last_error

    def cooldown_remaining_seconds(self) -> int:
        rem = self._cooldown_until_monotonic - time.monotonic()
        return max(0, int(rem + 0.999)) if rem > 0 else 0

    def clear_cooldown(self) -> None:
        self._cooldown_until_monotonic = 0.0
        self._cooldown_reason = None
        self._last_error = None

    def _record_history_rate_limit(self, resp: httpx.Response, fyers_symbol: str, err_detail: str) -> None:
        lower = err_detail.lower()
        is_daily_limit = any(tok in lower for tok in ("requests/day", "daily", "5,000", "plan limit"))
        cooldown_sec = 600.0 if is_daily_limit else 60.0
        raw_ra = resp.headers.get("Retry-After")
        if raw_ra:
            try:
                cooldown_sec = max(15.0, min(float(raw_ra), 3600.0))
            except Exception:
                pass
        self._cooldown_until_monotonic = time.monotonic() + cooldown_sec
        suffix = f": {err_detail}" if err_detail else ""
        base_msg = f"FYERS history returned HTTP 429 for {fyers_symbol}{suffix}"
        self._cooldown_reason = base_msg
        self._last_error = f"{base_msg} (history paused {int(cooldown_sec)}s to prevent quota drain)"
        logger.warning(self._last_error)

    async def fetch_candles(
        self,
        symbol: str,
        timeframe: str = "1m",
        from_date: Optional[str] = None,
        to_date: Optional[str] = None,
        limit: int = 1000,
        provider_symbol: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        self._last_error = None
        cd_rem = self.cooldown_remaining_seconds()
        if cd_rem > 0:
            reason = self._cooldown_reason or "FYERS history API rate-limited (HTTP 429)"
            self._last_error = f"{reason} (cooldown {cd_rem}s remaining)"
            return []

        ok, token, err = await self._auth.get_valid_token()
        if not ok or not token:
            self._last_error = err or "FYERS authentication failed"
            logger.warning("Cannot fetch FYERS candles: authentication failed (%s)", err)
            return []

        url = f"{self._auth.config.data_url.rstrip('/')}/history"
        cap = resolve_fyers_timeframe_capability(timeframe)
        res_code = cap.resolution
        source_tf = cap.source_timeframe
        fyers_symbol = normalize_fyers_symbol(symbol, provider_symbol)

        now_ist = datetime.now(IST)
        max_days = 360 if res_code in ("1D", "1W", "1M") else 95

        async def _fetch_window(win_from: str, win_to: str) -> List[Dict[str, Any]]:
            req_key = (fyers_symbol, res_code, win_from, win_to)
            existing_task = self._inflight_fetches.get(req_key)
            if existing_task is not None and not existing_task.done():
                res = await asyncio.shield(existing_task)
                return list(res)

            task = asyncio.create_task(
                self._execute_history_fetch(
                    url=url,
                    fyers_symbol=fyers_symbol,
                    res_code=res_code,
                    from_date=win_from,
                    to_date=win_to,
                )
            )
            self._inflight_fetches[req_key] = task
            try:
                res = await asyncio.shield(task)
                return list(res)
            finally:
                if self._inflight_fetches.get(req_key) is task and task.done():
                    self._inflight_fetches.pop(req_key, None)

        if from_date:
            eff_to = to_date or now_ist.strftime("%Y-%m-%d")
            eff_from = from_date
            try:
                dt_from = datetime.strptime(eff_from, "%Y-%m-%d")
                dt_to = datetime.strptime(eff_to, "%Y-%m-%d")
                if dt_to < dt_from:
                    dt_from = dt_to - timedelta(days=min(60, max_days))
                elif (dt_to - dt_from).days > max_days:
                    dt_from = dt_to - timedelta(days=max_days)
                eff_from = dt_from.strftime("%Y-%m-%d")
            except ValueError:
                pass
            source_bars = await _fetch_window(eff_from, eff_to)
        else:
            # Deep multi-chunk historical backfill for both initial tail loads and zoom-out (to_date) pagination
            if res_code == "1M":
                chunk_days, max_chunks, min_chunk_growth = 360, 4, 6
            elif res_code == "1W":
                chunk_days, max_chunks, min_chunk_growth = 360, 3, 20
            elif res_code == "1D":
                chunk_days, max_chunks, min_chunk_growth = 360, 2 if limit >= 300 else 1, 150
            elif res_code in ("60", "120", "240"):
                chunk_days, max_chunks, min_chunk_growth = 90, 2 if (not cap.is_native or limit >= 400 or to_date is not None) else 1, 200
            elif res_code in ("1", "2", "3"):
                chunk_days, max_chunks, min_chunk_growth = 30, 2 if to_date is not None else 1, 100
            else:
                chunk_days, max_chunks, min_chunk_growth = 75, 2 if to_date is not None else 1, 100

            chunk_end_dt = now_ist
            if to_date:
                try:
                    chunk_end_dt = datetime.strptime(to_date, "%Y-%m-%d").replace(tzinfo=IST)
                except ValueError:
                    chunk_end_dt = now_ist

            by_ts: Dict[int, Dict[str, Any]] = {}
            for _ in range(max_chunks):
                if self.cooldown_remaining_seconds() > 0:
                    break
                chunk_start_dt = chunk_end_dt - timedelta(days=chunk_days)
                chunk_bars = await _fetch_window(
                    chunk_start_dt.strftime("%Y-%m-%d"),
                    chunk_end_dt.strftime("%Y-%m-%d"),
                )
                if not chunk_bars:
                    break
                before_cnt = len(by_ts)
                for b in chunk_bars:
                    by_ts[int(b["open_time_ms"])] = b
                added_cnt = len(by_ts) - before_cnt
                if to_date is None:
                    if added_cnt < min_chunk_growth or len(by_ts) >= limit * 2:
                        break
                elif len(by_ts) >= limit:
                    break
                chunk_end_dt = chunk_start_dt - timedelta(days=1)

            source_bars = [by_ts[k] for k in sorted(by_ts.keys())]

        if not source_bars or cap.is_native or source_tf == timeframe:
            return source_bars

        # Deterministically aggregate non-native FYERS timeframes (3h, 6h, 8h, 12h, 12M, custom)
        src_inputs: List[CandleInput] = []
        for b in source_bars:
            try:
                src_inputs.append(
                    CandleInput(
                        symbol=fyers_symbol,
                        timeframe=source_tf,
                        open_time_ms=int(b["open_time_ms"]),
                        open=float(b["open"]),
                        high=float(b["high"]),
                        low=float(b["low"]),
                        close=float(b["close"]),
                        volume=float(b.get("volume") or 0.0),
                        is_complete=True,
                        source=str(b.get("source") or "fyers_rest"),
                    )
                )
            except Exception:
                continue

        if not src_inputs:
            return []

        agg_inputs, _ = aggregate_candles(
            src_inputs,
            source_timeframe=source_tf,
            target_timeframe=timeframe,
            source_label="FYERS_AGGREGATION",
        )
        return [
            {
                "open_time_ms": c.open_time_ms,
                "timestamp": c.open_time_ms,
                "open": c.open,
                "high": c.high,
                "low": c.low,
                "close": c.close,
                "volume": c.volume,
                "is_complete": c.is_complete,
                "source": c.source,
            }
            for c in agg_inputs
        ]

    async def _execute_history_fetch(
        self,
        *,
        url: str,
        fyers_symbol: str,
        res_code: str,
        from_date: str,
        to_date: str,
    ) -> List[Dict[str, Any]]:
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
                    logger.info("FYERS 401 received while fetching candles, clearing stale token and refreshing...")
                    self._auth.clear_session()
                    ref_ok, ref_token, ref_err = await self._auth.login()
                    if ref_ok and ref_token:
                        headers = self._auth.get_auth_headers()
                        retry_resp = await client.get(url, params=params, headers=headers)
                        if retry_resp.status_code == 429:
                            err_detail = self._extract_error_detail(retry_resp)
                            self._record_history_rate_limit(retry_resp, fyers_symbol, err_detail)
                            return []
                        if retry_resp.status_code != 200:
                            err_detail = self._extract_error_detail(retry_resp)
                            suffix = f": {err_detail}" if err_detail else ""
                            self._last_error = f"FYERS history returned HTTP {retry_resp.status_code} for {fyers_symbol} after refresh{suffix}"
                            logger.warning(self._last_error)
                            return []
                        retry_payload = retry_resp.json()
                        if isinstance(retry_payload, dict) and retry_payload.get("s") != "ok":
                            msg = str(retry_payload.get("message") or retry_payload.get("errmsg") or retry_payload.get("s") or "Unknown FYERS history error")
                            self._last_error = f"FYERS history error for {fyers_symbol}: {msg}"
                            logger.warning(self._last_error)
                            return []
                        return self._parse_candle_response(retry_payload)
                    self._last_error = ref_err or "FYERS session expired and re-authentication failed"
                    return []

                if resp.status_code == 429:
                    err_detail = self._extract_error_detail(resp)
                    self._record_history_rate_limit(resp, fyers_symbol, err_detail)
                    return []

                if resp.status_code != 200:
                    err_detail = self._extract_error_detail(resp)
                    suffix = f": {err_detail}" if err_detail else ""
                    self._last_error = f"FYERS history returned HTTP {resp.status_code} for {fyers_symbol}{suffix}"
                    logger.warning(self._last_error)
                    return []

                payload = resp.json()
                if isinstance(payload, dict) and payload.get("s") != "ok":
                    if payload.get("s") == "no_data":
                        self._last_error = f"FYERS returned no historical data for {fyers_symbol} ({from_date} to {to_date})"
                        return []
                    msg = str(payload.get("message") or payload.get("errmsg") or "Unknown FYERS history error")
                    self._last_error = f"FYERS history error for {fyers_symbol}: {msg}"
                    logger.warning(self._last_error)
                    return []

                return self._parse_candle_response(payload)

        except Exception as exc:
            self._last_error = f"Error fetching candles from FYERS: {exc}"
            logger.exception("Error fetching candles from FYERS: %s", exc)
            return []

    @staticmethod
    def _extract_error_detail(resp: httpx.Response) -> str:
        try:
            body = resp.json()
            if isinstance(body, dict):
                return str(body.get("message") or body.get("errmsg") or "")
        except Exception:
            pass
        return ""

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
