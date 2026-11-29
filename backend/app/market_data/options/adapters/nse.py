"""NSE India Options Chain Adapter (Indices & F&O Equities).

Fetches genuine live options chains for Indian NSE underlyings (NIFTY, BANKNIFTY,
FINNIFTY, MIDCPNIFTY, NIFTYNXT50, and NSE F&O equities like RELIANCE, TCS, HDFCBANK):
1. Uses authenticated FYERS API v3 (`/data/options-chain-v3`) when FYERS is configured and signed in.
2. Otherwise uses NSE India's live public v3 option chain endpoints
   (`/api/option-chain-contract-info` + `/api/option-chain-v3`) with browser session cookie warmup.

Strictly adheres to institutional provenance standards: never fabricates Open Interest or contracts.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import logging
import re
import time
from typing import Any
import httpx

from app.market_data.aggregator import is_indian_market_closed
from app.market_data.options.adapters.base import BaseOptionsAdapter
from app.market_data.options.calculator import (
    calculate_black_scholes_greeks,
    calculate_call_wall,
    calculate_gex_and_gamma_flip,
    calculate_max_pain,
    calculate_put_wall,
)
from app.market_data.options.models import (
    CoverageStatus,
    DataProvenance,
    NormalizedOptionsChain,
    OptionContract,
    OptionSide,
    OptionStatus,
    StrikeRow,
)
from app.market_data.options.validator import (
    determine_coverage_status,
    evaluate_chain_freshness,
    validate_contract,
)

logger = logging.getLogger(__name__)

IST = timezone(timedelta(hours=5, minutes=30))
NSE_RISK_FREE_RATE = 0.07  # Standard 91-day MIBOR / T-bill INR risk-free rate

NSE_INDICES = frozenset({"NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "NIFTYNXT50"})

NSE_LOT_SIZES: dict[str, float] = {
    "NIFTY": 75.0,
    "BANKNIFTY": 30.0,
    "FINNIFTY": 65.0,
    "MIDCPNIFTY": 120.0,
    "NIFTYNXT50": 25.0,
    "RELIANCE": 500.0,
    "TCS": 175.0,
    "HDFCBANK": 550.0,
    "ICICIBANK": 700.0,
    "INFY": 400.0,
    "SBIN": 750.0,
    "BHARTIARTL": 475.0,
    "ITC": 1600.0,
    "TATAMOTORS": 550.0,
    "MARUTI": 50.0,
    "BAJFINANCE": 125.0,
    "LT": 150.0,
}

FYERS_INDEX_MAP: dict[str, str] = {
    "NIFTY": "NSE:NIFTY50-INDEX",
    "BANKNIFTY": "NSE:NIFTYBANK-INDEX",
    "FINNIFTY": "NSE:FINNIFTY-INDEX",
    "MIDCPNIFTY": "NSE:MIDCPNIFTY-INDEX",
    "NIFTYNXT50": "NSE:NIFTYNXT50-INDEX",
}

_NSE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.nseindia.com/option-chain",
}

_MONTH_NUM: dict[str, int] = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}
_MONTH_ABBR = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def canonicalize_nse_underlying(symbol: str | None) -> str:
    """Normalize NSE index/equity aliases to canonical symbol (e.g. 'NIFTY 50' -> 'NIFTY')."""
    raw = (symbol or "NIFTY").strip().upper()
    if raw.startswith(("NSE:", "BSE:", "MCX:")):
        raw = raw.split(":", 1)[1]
    raw = re.sub(r"-(EQ|INDEX|FUT|OPT)$", "", raw)
    compact = re.sub(r"[\s_]+", "", raw)

    if compact in ("NIFTY50", "NIFTY"):
        return "NIFTY"
    if compact in ("NIFTYBANK", "BANKNIFTY"):
        return "BANKNIFTY"
    if compact in ("NIFTYFINSERVICE", "FINNIFTY"):
        return "FINNIFTY"
    if compact in ("NIFTYMIDSELECT", "MIDCPNIFTY"):
        return "MIDCPNIFTY"
    if compact in ("NIFTYNEXT50", "NIFTYNXT50"):
        return "NIFTYNXT50"
    return compact or "NIFTY"


def parse_nse_expiry(expiry_str: str) -> tuple[datetime, float, str]:
    """Parse NSE/FYERS expiry strings ('01-Dec-2026', '01Dec2026', '01-12-2026') to UTC datetime, DTE, and display."""
    now = datetime.now(timezone.utc)
    cleaned = (expiry_str or "").strip()
    dt: datetime | None = None

    for fmt in ("%d-%b-%Y", "%d-%m-%Y", "%d%b%Y", "%Y-%m-%d"):
        try:
            parsed = datetime.strptime(cleaned, fmt)
            # NSE derivatives settle at 15:30 IST = 10:00 UTC
            dt = parsed.replace(hour=10, minute=0, second=0, microsecond=0, tzinfo=timezone.utc)
            break
        except ValueError:
            continue

    if dt is None:
        m = re.match(r"^(\d{1,2})([A-Za-z]{3})(\d{2,4})$", cleaned.replace("-", ""))
        if m:
            day = int(m.group(1))
            month = _MONTH_NUM.get(m.group(2).upper(), 1)
            yr = int(m.group(3))
            if yr < 100:
                yr += 2000
            try:
                dt = datetime(yr, month, day, 10, 0, 0, tzinfo=timezone.utc)
            except ValueError:
                dt = None

    if dt is None:
        return now, 1.0, cleaned or "Expiry"

    dte = max(0.01, (dt - now).total_seconds() / 86400.0)
    canonical_display = f"{dt.day:02d} {_MONTH_ABBR[dt.month - 1]} {dt.year}"
    return dt, dte, canonical_display


def parse_nse_timestamp_ms(ts_str: str | None) -> int | None:
    """Parse NSE IST timestamp string ('27-Nov-2026 12:07:52') to UTC epoch ms."""
    if not ts_str or not isinstance(ts_str, str):
        return None
    for fmt in ("%d-%b-%Y %H:%M:%S", "%d-%m-%Y %H:%M:%S"):
        try:
            dt_ist = datetime.strptime(ts_str.strip(), fmt).replace(tzinfo=IST)
            return int(dt_ist.astimezone(timezone.utc).timestamp() * 1000)
        except ValueError:
            continue
    return None


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        f = float(val)
        return f if f == f else default
    except (ValueError, TypeError):
        return default


def _normalize_expiry_match_key(exp: str | None) -> str:
    return re.sub(r"[^A-Za-z0-9]", "", (exp or "").strip()).upper()


class NseOptionsAdapter(BaseOptionsAdapter):
    """Fetches real Indian NSE option chains via authenticated FYERS v3 or NSE India public v3 API."""

    FYERS_CHAIN_URL = "https://api-t1.fyers.in/data/options-chain-v3"
    NSE_COOKIE_URL = "https://www.nseindia.com/option-chain"
    NSE_CONTRACT_INFO_URL = "https://www.nseindia.com/api/option-chain-contract-info"
    NSE_CHAIN_V3_URL = "https://www.nseindia.com/api/option-chain-v3"

    _shared_cookies: dict[str, str] = {}
    _cookie_fetched_at: float = 0.0
    _cookie_lock: asyncio.Lock | None = None

    def __init__(
        self,
        timeout_sec: float = 10.0,
        fyers_provider: Any = None,
        provider_label: str = "NSE",
    ):
        self.timeout_sec = timeout_sec
        self._fyers_provider = fyers_provider
        self._provider_label = (provider_label or "NSE").upper()

    @classmethod
    def _get_lock(cls) -> asyncio.Lock:
        if cls._cookie_lock is None:
            cls._cookie_lock = asyncio.Lock()
        return cls._cookie_lock

    async def _ensure_nse_cookies(self, client: httpx.AsyncClient, force_refresh: bool = False) -> None:
        now = time.time()
        if not force_refresh and self._shared_cookies and (now - self._cookie_fetched_at) < 240.0:
            client.cookies.update(self._shared_cookies)
            return

        async with self._get_lock():
            now2 = time.time()
            if not force_refresh and self._shared_cookies and (now2 - self._cookie_fetched_at) < 240.0:
                client.cookies.update(self._shared_cookies)
                return
            resp = await client.get(self.NSE_COOKIE_URL)
            if resp.status_code == 200 and client.cookies:
                NseOptionsAdapter._shared_cookies = dict(client.cookies.items())
                NseOptionsAdapter._cookie_fetched_at = time.time()

    async def _nse_get_json(self, client: httpx.AsyncClient, url: str, params: dict[str, str]) -> dict[str, Any]:
        await self._ensure_nse_cookies(client, force_refresh=False)
        resp = await client.get(url, params=params)
        if resp.status_code in (401, 403):
            await self._ensure_nse_cookies(client, force_refresh=True)
            resp = await client.get(url, params=params)
        if resp.status_code != 200:
            raise RuntimeError(f"NSE endpoint {url} returned HTTP {resp.status_code}")
        data = resp.json()
        if isinstance(data, dict) and not data:
            await self._ensure_nse_cookies(client, force_refresh=True)
            resp2 = await client.get(url, params=params)
            if resp2.status_code == 200:
                data2 = resp2.json()
                if isinstance(data2, dict) and data2:
                    return data2
        return data if isinstance(data, dict) else {}

    async def fetch_chain(
        self,
        underlying: str,
        expiry: str | None = None,
        spot_price: float | None = None,
    ) -> NormalizedOptionsChain:
        canonical = canonicalize_nse_underlying(underlying)

        # 1. Try authenticated FYERS Option Chain v3 when user has active FYERS session
        if self._fyers_provider is not None:
            try:
                fyers_chain = await self._try_fetch_fyers(canonical, expiry, spot_price)
                if fyers_chain is not None:
                    return fyers_chain
            except Exception as exc:
                logger.warning("FYERS v3 option chain attempt failed for %s: %s", canonical, exc)

        # 2. Fetch live NSE India public Option Chain v3
        try:
            return await self._fetch_from_nse_public(canonical, expiry, spot_price)
        except Exception as exc:
            logger.warning("NSE public option chain unavailable for %s: %s", canonical, exc)
            return self._create_unavailable_chain(
                canonical,
                f"NSE Option Chain unavailable for {canonical}: {exc}",
                spot_price,
            )

    async def _try_fetch_fyers(
        self,
        canonical: str,
        expiry: str | None,
        spot_price: float | None,
    ) -> NormalizedOptionsChain | None:
        auth_mgr = getattr(self._fyers_provider, "auth_manager", None)
        cfg = getattr(self._fyers_provider, "config", None)
        if not auth_mgr or not cfg or not getattr(cfg, "is_configured", False):
            return None

        ok, token, _ = await auth_mgr.get_valid_token()
        if not ok or not token:
            return None

        fyers_sym = FYERS_INDEX_MAP.get(canonical, f"NSE:{canonical}-EQ")
        if hasattr(auth_mgr, "get_auth_headers"):
            headers = dict(auth_mgr.get_auth_headers())
        else:
            headers = {"Authorization": str(getattr(cfg, "auth_token_header", "")), "Content-Type": "application/json"}

        async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
            resp = await client.get(
                self.FYERS_CHAIN_URL,
                headers=headers,
                params={"symbol": fyers_sym, "strikecount": "50", "greeks": "1"},
            )
            if resp.status_code == 401 and hasattr(auth_mgr, "clear_session") and hasattr(auth_mgr, "login"):
                auth_mgr.clear_session()
                ref_ok, _, _ = await auth_mgr.login()
                if ref_ok and hasattr(auth_mgr, "get_auth_headers"):
                    headers = dict(auth_mgr.get_auth_headers())
                    resp = await client.get(
                        self.FYERS_CHAIN_URL,
                        headers=headers,
                        params={"symbol": fyers_sym, "strikecount": "50", "greeks": "1"},
                    )
            if resp.status_code != 200:
                return None
            payload = resp.json()
            if payload.get("s") != "ok":
                return None

            data = payload.get("data") or {}
            exp_list = data.get("expiryData") or []
            if not exp_list:
                return None

            selected_exp_obj = exp_list[0]
            if expiry:
                req_key = _normalize_expiry_match_key(expiry)
                matched = next(
                    (e for e in exp_list if _normalize_expiry_match_key(str(e.get("date", ""))) == req_key),
                    None,
                )
                if matched and str(matched.get("timestamp")) != str(exp_list[0].get("timestamp")):
                    selected_exp_obj = matched
                    resp2 = await client.get(
                        self.FYERS_CHAIN_URL,
                        headers=headers,
                        params={
                            "symbol": fyers_sym,
                            "strikecount": "50",
                            "greeks": "1",
                            "timestamp": str(matched.get("timestamp")),
                        },
                    )
                    if resp2.status_code == 200 and resp2.json().get("s") == "ok":
                        data = resp2.json().get("data") or data

            options_chain = data.get("optionsChain") or []
            if not options_chain:
                return None

            raw_spot = _safe_float(data.get("ltp"), 0.0)
            # Filter option rows (FYERS optionsChain may include an underlying row with strike_price == -1)
            by_strike: dict[float, dict[str, Any]] = {}
            for item in options_chain:
                k = _safe_float(item.get("strike_price"), -1.0)
                opt_type = str(item.get("option_type") or "").upper()
                if k <= 0 or opt_type not in ("CE", "PE"):
                    continue
                slot = by_strike.setdefault(k, {"CE": None, "PE": None})
                slot[opt_type] = item

            if not by_strike:
                return None

            avail_dates = [str(e.get("date")) for e in exp_list if e.get("date")]
            target_expiry = str(selected_exp_obj.get("date") or avail_dates[0])
            now_ms = int(time.time() * 1000)

            chain = self._build_normalized_chain(
                canonical=canonical,
                by_strike=by_strike,
                available_expiry_strings=avail_dates,
                selected_expiry=target_expiry,
                effective_spot=raw_spot if raw_spot > 0 else (spot_price or 0.0),
                provider_timestamp_ms=now_ms,
                source_tag="FYERS_V3_OPTIONS_API",
                exchange_label="NSE",
                field_style="fyers",
            )
            # If NSE regular session (09:15-15:30 IST Mon-Fri) is closed, clarify closing snapshot accurately
            now_ist = datetime.fromtimestamp(now_ms / 1000.0, tz=IST)
            market_open_min = 9 * 60 + 15
            market_close_min = 15 * 60 + 30
            now_min = now_ist.hour * 60 + now_ist.minute
            is_regular_nse_open = now_ist.weekday() < 5 and (market_open_min <= now_min <= market_close_min)
            if not is_regular_nse_open:
                chain.status = OptionStatus.DELAYED
                chain.is_stale = False
                chain.status_reason = (
                    "FYERS NSE closing/off-hours session snapshot (NSE regular market hours: 09:15-15:30 IST). "
                    "Live real-time streaming resumes at market open."
                )
            return chain

    async def _fetch_from_nse_public(
        self,
        canonical: str,
        expiry: str | None,
        spot_price: float | None,
    ) -> NormalizedOptionsChain:
        nse_type = "Indices" if canonical in NSE_INDICES else "Equity"
        async with httpx.AsyncClient(
            timeout=self.timeout_sec,
            follow_redirects=True,
            headers=_NSE_HEADERS,
        ) as client:
            info = await self._nse_get_json(
                client,
                self.NSE_CONTRACT_INFO_URL,
                {"symbol": canonical},
            )
            exp_dates: list[str] = [str(x) for x in (info.get("expiryDates") or []) if x]
            if not exp_dates:
                return self._create_unavailable_chain(
                    canonical,
                    f"NSE does not list active F&O options contracts for {canonical}.",
                    spot_price,
                )

            target_expiry = exp_dates[0]
            if expiry:
                req_key = _normalize_expiry_match_key(expiry)
                matched = next(
                    (e for e in exp_dates if _normalize_expiry_match_key(e) == req_key),
                    None,
                )
                if matched:
                    target_expiry = matched

            payload = await self._nse_get_json(
                client,
                self.NSE_CHAIN_V3_URL,
                {"type": nse_type, "symbol": canonical, "expiry": target_expiry},
            )

        records = payload.get("records") or {}
        raw_rows = records.get("data") or []
        if not raw_rows:
            return self._create_unavailable_chain(
                canonical,
                f"NSE returned empty option chain data for {canonical} ({target_expiry}).",
                spot_price,
            )

        rec_spot = _safe_float(records.get("underlyingValue"), 0.0)
        provider_ts_ms = parse_nse_timestamp_ms(records.get("timestamp"))
        rec_expiries = [str(x) for x in (records.get("expiryDates") or exp_dates) if x]

        by_strike: dict[float, dict[str, Any]] = {}
        for row in raw_rows:
            k = _safe_float(row.get("strikePrice"), -1.0)
            if k <= 0:
                continue
            by_strike[k] = {
                "CE": row.get("CE"),
                "PE": row.get("PE"),
            }
            if rec_spot <= 0:
                leg = row.get("CE") or row.get("PE") or {}
                rec_spot = _safe_float(leg.get("underlyingValue"), 0.0)

        effective_spot = rec_spot if rec_spot > 0 else (spot_price or 0.0)
        return self._build_normalized_chain(
            canonical=canonical,
            by_strike=by_strike,
            available_expiry_strings=rec_expiries,
            selected_expiry=target_expiry,
            effective_spot=effective_spot,
            provider_timestamp_ms=provider_ts_ms,
            source_tag="NSE_INDIA_V3_API",
            exchange_label="NSE",
            field_style="nse",
        )

    def _build_normalized_chain(
        self,
        *,
        canonical: str,
        by_strike: dict[float, dict[str, Any]],
        available_expiry_strings: list[str],
        selected_expiry: str,
        effective_spot: float,
        provider_timestamp_ms: int | None,
        source_tag: str,
        exchange_label: str,
        field_style: str,
    ) -> NormalizedOptionsChain:
        now_ms = int(time.time() * 1000)
        multiplier = NSE_LOT_SIZES.get(canonical, 1.0)

        expiry_meta_list: list[dict[str, Any]] = []
        for exp_code in available_expiry_strings[:10]:
            _, exp_dte, formatted = parse_nse_expiry(exp_code)
            expiry_meta_list.append({
                "code": exp_code,
                "formatted": formatted,
                "dte": round(exp_dte, 1),
                "label": f"{round(exp_dte, 0):.0f}d",
            })

        exp_dt, target_dte, _ = parse_nse_expiry(selected_expiry)
        time_years = max(0.001, target_dte / 365.0)
        exp_ts_ms = int(exp_dt.timestamp() * 1000)

        sorted_strikes = sorted(by_strike.keys())
        if effective_spot <= 0 and sorted_strikes:
            effective_spot = sorted_strikes[len(sorted_strikes) // 2]

        # Estimate fallback median IV from non-zero exchange IVs near ATM
        iv_samples: list[float] = []
        for k in sorted_strikes:
            pair = by_strike[k]
            for leg in (pair.get("CE"), pair.get("PE")):
                if leg:
                    iv_val = _safe_float(
                        leg.get("impliedVolatility") if field_style == "nse" else (leg.get("greeks", {}) or {}).get("iv") or leg.get("iv"),
                        0.0,
                    )
                    if 1.0 <= iv_val <= 200.0:
                        iv_samples.append(iv_val)
        iv_samples.sort()
        fallback_iv = iv_samples[len(iv_samples) // 2] if iv_samples else 15.0

        def _make_contract(k: float, side: OptionSide, raw: dict[str, Any] | None) -> OptionContract:
            suffix = "CE" if side == OptionSide.CALL else "PE"
            default_sym = f"NSE:{canonical}{re.sub(r'[^A-Za-z0-9]', '', selected_expiry).upper()}{int(k) if k.is_integer() else k}{suffix}"
            if not raw:
                return OptionContract(
                    symbol=default_sym,
                    strike=k,
                    side=side,
                    expiry=selected_expiry,
                    expiry_timestamp_ms=exp_ts_ms,
                    dte=target_dte,
                    open_interest=0.0,
                    volume=0.0,
                    bid=0.0,
                    ask=0.0,
                    mark_price=0.0,
                    iv=0.0,
                    delta=0.0,
                    gamma=0.0,
                    theta=0.0,
                    vega=0.0,
                    multiplier=multiplier,
                    oi_change=0.0,
                    oi_change_pct=0.0,
                    is_itm=(k < effective_spot) if side == OptionSide.CALL else (k > effective_spot),
                )

            if field_style == "fyers":
                sym = str(raw.get("symbol") or default_sym)
                oi = max(0.0, _safe_float(raw.get("oi"), 0.0))
                oi_ch = _safe_float(raw.get("oich", raw.get("oi_change")), 0.0)
                prev_oi = oi - oi_ch
                oi_ch_pct = round((oi_ch / prev_oi) * 100.0, 2) if prev_oi > 0 else 0.0
                vol = max(0.0, _safe_float(raw.get("volume"), 0.0))
                ltp = _safe_float(raw.get("ltp"), 0.0)
                bid = _safe_float(raw.get("bid"), 0.0)
                ask = _safe_float(raw.get("ask"), 0.0)
                g_dict = raw.get("greeks") or {}
                iv_pct = _safe_float(g_dict.get("iv") or raw.get("iv"), fallback_iv)
                bs_fallback = calculate_black_scholes_greeks(
                    spot=effective_spot,
                    strike=k,
                    time_years=time_years,
                    rate=NSE_RISK_FREE_RATE,
                    volatility=max(0.01, (iv_pct or fallback_iv) / 100.0),
                    is_call=(side == OptionSide.CALL),
                )
                delta = _safe_float(g_dict.get("delta"), bs_fallback["delta"])
                gamma = _safe_float(g_dict.get("gamma"), bs_fallback["gamma"])
                theta = _safe_float(g_dict.get("theta"), bs_fallback["theta"])
                vega = _safe_float(g_dict.get("vega"), bs_fallback["vega"])
            else:
                sym = str(raw.get("identifier") or default_sym)
                oi = max(0.0, _safe_float(raw.get("openInterest"), 0.0))
                oi_ch = _safe_float(raw.get("changeinOpenInterest"), 0.0)
                oi_ch_pct = _safe_float(raw.get("pchangeinOpenInterest"), 0.0)
                vol = max(0.0, _safe_float(raw.get("totalTradedVolume"), 0.0))
                ltp = _safe_float(raw.get("lastPrice"), 0.0)
                bid = _safe_float(raw.get("buyPrice1"), 0.0)
                ask = _safe_float(raw.get("sellPrice1"), 0.0)
                iv_pct = _safe_float(raw.get("impliedVolatility"), 0.0)
                if iv_pct <= 0:
                    iv_pct = fallback_iv
                if ltp <= 0 and bid > 0 and ask > 0:
                    ltp = round((bid + ask) / 2.0, 2)
                bs = calculate_black_scholes_greeks(
                    spot=effective_spot,
                    strike=k,
                    time_years=time_years,
                    rate=NSE_RISK_FREE_RATE,
                    volatility=max(0.01, iv_pct / 100.0),
                    is_call=(side == OptionSide.CALL),
                )
                delta = bs["delta"]
                gamma = bs["gamma"]
                theta = bs["theta"]
                vega = bs["vega"]

            return OptionContract(
                symbol=sym,
                strike=k,
                side=side,
                expiry=selected_expiry,
                expiry_timestamp_ms=exp_ts_ms,
                dte=target_dte,
                open_interest=oi,
                volume=vol,
                bid=round(bid, 2) if bid > 0 else 0.0,
                ask=round(ask, 2) if ask > 0 else 0.0,
                mark_price=round(ltp, 2) if ltp > 0 else 0.0,
                iv=round(iv_pct, 2),
                delta=round(delta, 4),
                gamma=round(gamma, 6),
                theta=round(theta, 2),
                vega=round(vega, 2),
                multiplier=multiplier,
                oi_change=oi_ch,
                oi_change_pct=oi_ch_pct,
                is_itm=(k < effective_spot) if side == OptionSide.CALL else (k > effective_spot),
            )

        strike_rows: list[StrikeRow] = []
        tot_call_oi = 0.0
        tot_put_oi = 0.0

        for k in sorted_strikes:
            pair = by_strike[k]
            call_c = _make_contract(k, OptionSide.CALL, pair.get("CE"))
            put_c = _make_contract(k, OptionSide.PUT, pair.get("PE"))
            if not validate_contract(call_c) or not validate_contract(put_c):
                continue
            # Keep strikes near ATM / with any activity or reasonable breadth
            dist_pct = ((k - effective_spot) / effective_spot) * 100.0 if effective_spot > 0 else 0.0
            row = StrikeRow(
                strike=k,
                is_atm=False,
                distance_from_spot_pct=dist_pct,
                call=call_c,
                put=put_c,
                net_oi=round(call_c.open_interest - put_c.open_interest, 2),
            )
            strike_rows.append(row)
            tot_call_oi += call_c.open_interest
            tot_put_oi += put_c.open_interest

        if not strike_rows:
            return self._create_unavailable_chain(
                canonical,
                f"No valid option strikes returned for {canonical} ({selected_expiry}).",
                effective_spot,
            )

        atm_row = min(strike_rows, key=lambda r: abs(r.strike - effective_spot))
        atm_row.is_atm = True

        # Return full strike ladder so traders can inspect and backtest deep ITM / OTM strikes
        window_rows = strike_rows

        call_wall_k, _ = calculate_call_wall(strike_rows)
        put_wall_k, _ = calculate_put_wall(strike_rows)
        max_pain_k = calculate_max_pain(strike_rows, multiplier=multiplier)
        gamma_flip_k, call_gex_wall_k, put_gex_wall_k, net_gex_millions = calculate_gex_and_gamma_flip(
            strike_rows,
            spot=effective_spot,
            multiplier=multiplier,
        )
        pcr = round(tot_put_oi / tot_call_oi, 3) if tot_call_oi > 0 else 0.0

        is_stale, freshness = evaluate_chain_freshness(provider_timestamp_ms, max_age_sec=300.0)
        obs_status = "CONFIRMED" if provider_timestamp_ms else "UNKNOWN"
        coverage = determine_coverage_status(window_rows, requested_scope_count=20)
        status_reason: str | None = None
        if freshness == OptionStatus.STALE:
            status_reason = (
                "NSE closing/off-hours session snapshot (NSE regular market hours: 09:15-15:30 IST). "
                "Showing official exchange OI, IV & closing premiums."
            )
            if provider_timestamp_ms and is_indian_market_closed(now_ms, provider_timestamp_ms):
                # Off-hours EOD snapshot from latest NSE session is valid closing exchange data (not broken stale)
                is_stale = False
                freshness = OptionStatus.DELAYED

        return NormalizedOptionsChain(
            underlying=canonical,
            provider=self._provider_label,
            exchange=exchange_label,
            spot_price=round(effective_spot, 2),
            spot_change_24h_pct=0.0,
            status=freshness,
            status_reason=status_reason,
            coverage_status=coverage,
            selected_expiry=selected_expiry,
            available_expiries=[m["code"] for m in expiry_meta_list],
            available_expiries_meta=expiry_meta_list,
            strikes=window_rows,
            total_call_oi=round(tot_call_oi, 2),
            total_put_oi=round(tot_put_oi, 2),
            pcr_ratio=pcr,
            max_pain_strike=max_pain_k,
            gamma_flip_strike=gamma_flip_k,
            estimated_gamma_flip_strike=gamma_flip_k,
            call_gamma_wall_strike=call_gex_wall_k,
            call_gex_wall_strike=call_gex_wall_k,
            put_gamma_wall_strike=put_gex_wall_k,
            put_gex_wall_strike=put_gex_wall_k,
            net_gex_usd=net_gex_millions,
            contract_multiplier=multiplier,
            quote_currency="INR",
            source=source_tag,
            data_provenance=DataProvenance.EXCHANGE_REAL,
            updated_at_ms=provider_timestamp_ms or now_ms,
            is_stale=is_stale,
            price_status=freshness,
            iv_status=freshness,
            oi_status=freshness,
            gex_status=OptionStatus.MODELLED,
            oi_freshness_policy="NSE India publishes exchange Open Interest and Change in OI during NSE session.",
            oi_delay_hours=0.0,
            provider_timestamp_ms=provider_timestamp_ms,
            observation_time_status=obs_status,
            gex_methodology={
                "model_name": "Modelled Dealer Gamma Exposure Proxy (NSE INR)",
                "currency": "INR",
                "contract_multiplier": multiplier,
                "oi_freshness": "REALTIME_NSE",
            },
        )

    def _create_unavailable_chain(
        self,
        underlying: str,
        reason: str,
        spot_price: float | None = None,
    ) -> NormalizedOptionsChain:
        now_ms = int(time.time() * 1000)
        return NormalizedOptionsChain(
            underlying=underlying,
            provider=self._provider_label,
            exchange="NSE",
            spot_price=spot_price or 0.0,
            spot_change_24h_pct=0.0,
            status=OptionStatus.UNAVAILABLE,
            status_reason=reason,
            coverage_status=CoverageStatus.UNAVAILABLE,
            selected_expiry=None,
            available_expiries=[],
            available_expiries_meta=[],
            strikes=[],
            total_call_oi=0.0,
            total_put_oi=0.0,
            pcr_ratio=0.0,
            max_pain_strike=None,
            gamma_flip_strike=None,
            call_gamma_wall_strike=None,
            put_gamma_wall_strike=None,
            net_gex_usd=0.0,
            contract_multiplier=NSE_LOT_SIZES.get(underlying, 1.0),
            quote_currency="INR",
            source="NSE_INDIA_V3_API",
            data_provenance=DataProvenance.UNAVAILABLE,
            updated_at_ms=now_ms,
            is_stale=False,
            price_status=OptionStatus.UNAVAILABLE,
            iv_status=OptionStatus.UNAVAILABLE,
            oi_status=OptionStatus.UNAVAILABLE,
            gex_status=OptionStatus.UNAVAILABLE,
            oi_freshness_policy="NSE India publishes exchange Open Interest and Change in OI.",
            oi_delay_hours=0.0,
            provider_timestamp_ms=None,
            observation_time_status="UNKNOWN",
            gex_methodology={},
        )
