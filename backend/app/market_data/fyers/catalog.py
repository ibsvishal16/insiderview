"""Catalog definitions and full NSE master discovery helpers for FYERS (NSE & BSE).

Provides all NSE Capital Market equities (-EQ, -BE, -SM, -ST, -BZ), ETFs, and NSE/BSE Indices
with FYERS canonical symbol formatting:
- Equities/ETFs: 'NSE:RELIANCE-EQ', 'NSE:20MICRONS-EQ', 'NSE:ABSLBANETF-EQ', ...
- Indices: 'NSE:NIFTY50-INDEX', 'NSE:NIFTYBANK-INDEX', 'BSE:SENSEX-INDEX', ...
"""

from __future__ import annotations

import csv
import io
import logging
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import httpx
import time

from .nse_master_data import load_bundled_nse_cm_rows
from .nse_fo_master_data import (
    load_bundled_nse_fo_futures,
    load_bundled_nse_fo_options,
)

logger = logging.getLogger(__name__)

FYERS_NSE_CM_CSV_URL = "https://public.fyers.in/sym_details/NSE_CM.csv"
FYERS_NSE_FO_CSV_URL = "https://public.fyers.in/sym_details/NSE_FO.csv"
FYERS_INDEX_HSM_MAP_URL = "https://public.fyers.in/sym_details/index_hsm_mapping.json"
VALID_NSE_SERIES = frozenset({"EQ", "BE", "SM", "ST", "BZ", "INDEX"})

FYERS_FO_INDEX_UNDERLYINGS = frozenset({
    "NIFTY",
    "BANKNIFTY",
    "FINNIFTY",
    "MIDCPNIFTY",
    "NIFTYNXT50",
    "INDIAVIX",
})

FYERS_FO_UNDERLYING_TO_SPOT: Dict[str, str] = {
    "NIFTY": "NIFTY 50",
    "BANKNIFTY": "BANKNIFTY",
    "FINNIFTY": "FINNIFTY",
    "MIDCPNIFTY": "MIDCPNIFTY",
    "NIFTYNXT50": "NIFTY NEXT 50",
}

_FYERS_FO_PRIORITY_UNDERLYINGS: Dict[str, int] = {
    "NIFTY": 0,
    "BANKNIFTY": 1,
    "FINNIFTY": 2,
    "MIDCPNIFTY": 3,
    "NIFTYNXT50": 4,
    "RELIANCE": 5,
    "HDFCBANK": 6,
    "ICICIBANK": 7,
    "SBIN": 8,
    "INFY": 9,
    "TCS": 10,
}

CORE_FYERS_INSTRUMENTS: List[Dict[str, Any]] = [
    # Benchmark & Sectoral Indices
    {
        "id": "FYERS:INDEX:NIFTY50",
        "symbol": "NIFTY 50",
        "displayName": "Nifty 50 Index",
        "assetCategory": "INDEX",
        "baseCurrency": "NIFTY",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "INDEX",
        "providerSymbol": "NSE:NIFTY50-INDEX",
        "providerPair": "NSE:INDEX",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": True,
    },
    {
        "id": "FYERS:INDEX:BANKNIFTY",
        "symbol": "BANKNIFTY",
        "displayName": "Nifty Bank Index",
        "assetCategory": "INDEX",
        "baseCurrency": "BANKNIFTY",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "INDEX",
        "providerSymbol": "NSE:NIFTYBANK-INDEX",
        "providerPair": "NSE:INDEX",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": True,
    },
    {
        "id": "FYERS:INDEX:FINNIFTY",
        "symbol": "FINNIFTY",
        "displayName": "Nifty Financial Services Index",
        "assetCategory": "INDEX",
        "baseCurrency": "FINNIFTY",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "INDEX",
        "providerSymbol": "NSE:FINNIFTY-INDEX",
        "providerPair": "NSE:INDEX",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": True,
    },
    {
        "id": "FYERS:INDEX:MIDCPNIFTY",
        "symbol": "MIDCPNIFTY",
        "displayName": "Nifty Midcap Select Index",
        "assetCategory": "INDEX",
        "baseCurrency": "MIDCPNIFTY",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "INDEX",
        "providerSymbol": "NSE:MIDCPNIFTY-INDEX",
        "providerPair": "NSE:INDEX",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": True,
    },
    {
        "id": "FYERS:INDEX:SENSEX",
        "symbol": "SENSEX",
        "displayName": "BSE Sensex Index",
        "assetCategory": "INDEX",
        "baseCurrency": "SENSEX",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "INDEX",
        "providerSymbol": "BSE:SENSEX-INDEX",
        "providerPair": "BSE:INDEX",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "BSE",
        "isIndex": True,
    },
    {
        "id": "FYERS:INDEX:BANKEX",
        "symbol": "BANKEX",
        "displayName": "BSE Bankex Index",
        "assetCategory": "INDEX",
        "baseCurrency": "BANKEX",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "INDEX",
        "providerSymbol": "BSE:BANKEX-INDEX",
        "providerPair": "BSE:INDEX",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "BSE",
        "isIndex": True,
    },

    # Top NSE Equities
    {
        "id": "FYERS:STOCK:RELIANCE",
        "symbol": "RELIANCE",
        "displayName": "Reliance Industries Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "RELIANCE",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:RELIANCE-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:TCS",
        "symbol": "TCS",
        "displayName": "Tata Consultancy Services Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "TCS",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:TCS-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:HDFCBANK",
        "symbol": "HDFCBANK",
        "displayName": "HDFC Bank Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "HDFCBANK",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:HDFCBANK-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:ICICIBANK",
        "symbol": "ICICIBANK",
        "displayName": "ICICI Bank Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "ICICIBANK",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:ICICIBANK-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:INFY",
        "symbol": "INFY",
        "displayName": "Infosys Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "INFY",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:INFY-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:SBIN",
        "symbol": "SBIN",
        "displayName": "State Bank of India",
        "assetCategory": "STOCK",
        "baseCurrency": "SBIN",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:SBIN-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:BHARTIARTL",
        "symbol": "BHARTIARTL",
        "displayName": "Bharti Airtel Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "BHARTIARTL",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:BHARTIARTL-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:ITC",
        "symbol": "ITC",
        "displayName": "ITC Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "ITC",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:ITC-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:TATAMOTORS",
        "symbol": "TATAMOTORS",
        "displayName": "Tata Motors Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "TATAMOTORS",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:TATAMOTORS-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:MARUTI",
        "symbol": "MARUTI",
        "displayName": "Maruti Suzuki India Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "MARUTI",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:MARUTI-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:BAJFINANCE",
        "symbol": "BAJFINANCE",
        "displayName": "Bajaj Finance Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "BAJFINANCE",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:BAJFINANCE-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
    {
        "id": "FYERS:STOCK:LT",
        "symbol": "LT",
        "displayName": "Larsen & Toubro Ltd",
        "assetCategory": "STOCK",
        "baseCurrency": "LT",
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": "NSE:LT-EQ",
        "providerPair": "NSE:EQUITY",
        "pipSize": 0.05,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    },
]


def _make_nse_instrument_record(
    symbol: str,
    display_name: str,
    provider_symbol: str,
    pip_size: float,
    is_index: bool,
    series: str,
) -> Dict[str, Any]:
    clean_sym = symbol.strip().upper()
    clean_id_suffix = re.sub(r"[^A-Z0-9]+", "_", clean_sym).strip("_") or "UNKNOWN"
    safe_pip = float(pip_size) if pip_size and float(pip_size) > 0 else 0.05
    if is_index:
        return {
            "id": f"FYERS:INDEX:{clean_id_suffix}",
            "symbol": clean_sym,
            "displayName": display_name.strip() or clean_sym,
            "assetCategory": "INDEX",
            "baseCurrency": clean_sym.replace(" ", ""),
            "quoteCurrency": "INR",
            "dataProvider": "FYERS",
            "productType": "INDEX",
            "providerSymbol": provider_symbol.strip(),
            "providerPair": "NSE:INDEX",
            "pipSize": safe_pip,
            "pricePrecision": 2,
            "exchange": "NSE",
            "isIndex": True,
        }
    return {
        "id": f"FYERS:STOCK:{clean_sym}",
        "symbol": clean_sym,
        "displayName": display_name.strip() or clean_sym,
        "assetCategory": "STOCK",
        "baseCurrency": clean_sym,
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "STOCK",
        "providerSymbol": provider_symbol.strip(),
        "providerPair": f"NSE:{series or 'EQ'}",
        "pipSize": safe_pip,
        "pricePrecision": 2,
        "exchange": "NSE",
        "isIndex": False,
    }


def parse_fyers_nse_cm_csv(
    csv_text: str,
    index_names: Optional[Dict[str, str]] = None,
) -> List[Tuple[str, str, str, float, bool, str]]:
    """Parse FYERS public NSE_CM.csv into normalized instrument tuples."""
    parsed: List[Tuple[str, str, str, float, bool, str]] = []
    seen_provider_syms: set[str] = set()
    idx_lookup = index_names or {}

    for row in csv.reader(io.StringIO(csv_text)):
        if len(row) < 14:
            continue
        provider_sym = row[9].strip()
        if not provider_sym.startswith("NSE:") or "-" not in provider_sym:
            continue
        series = provider_sym.rsplit("-", 1)[1].upper()
        if series not in VALID_NSE_SERIES or provider_sym in seen_provider_syms:
            continue
        short_sym = row[13].strip().upper()
        if not short_sym:
            continue
        seen_provider_syms.add(provider_sym)

        raw_name = row[1].strip()
        is_idx = series == "INDEX"
        if is_idx:
            display_name = idx_lookup.get(provider_sym) or raw_name.removesuffix("-INDEX").strip() or short_sym
        else:
            display_name = raw_name or short_sym

        try:
            tick = float(row[4])
        except (TypeError, ValueError):
            tick = 0.05
        if tick <= 0:
            tick = 0.05

        parsed.append((short_sym, display_name, provider_sym, tick, is_idx, series))

    return parsed


def _make_nse_fo_future_record(
    provider_symbol: str,
    display_name: str,
    underlying: str,
    expiry_epoch_sec: int,
    lot_size: int,
    tick_size: float,
    seg_type: str,
) -> Dict[str, Any]:
    prov = provider_symbol.strip().upper()
    clean_sym = prov.split(":", 1)[1] if ":" in prov else prov
    clean_id_suffix = re.sub(r"[^A-Z0-9]+", "_", clean_sym).strip("_") or "UNKNOWN"
    und_upper = underlying.strip().upper() or clean_sym
    is_idx = und_upper in FYERS_FO_INDEX_UNDERLYINGS or seg_type.strip() == "11"
    safe_pip = float(tick_size) if tick_size and float(tick_size) > 0 else 0.05
    return {
        "id": f"FYERS:FUTURES:{clean_id_suffix}",
        "symbol": clean_sym,
        "displayName": display_name.strip() or clean_sym,
        "assetCategory": "INDEX" if is_idx else "STOCK",
        "baseCurrency": und_upper,
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "FUTURES",
        "providerSymbol": prov,
        "providerPair": prov,
        "marginCurrency": "INR",
        "pipSize": safe_pip,
        "pricePrecision": 2,
        "quantityPrecision": 0,
        "isActive": True,
        "feedStatus": "CONNECTED",
        "lotSize": int(lot_size) if lot_size and int(lot_size) > 0 else 1,
        "expiryEpochSec": int(expiry_epoch_sec) if expiry_epoch_sec else 0,
    }


def _make_nse_fo_option_record(
    provider_symbol: str,
    display_name: str,
    underlying: str,
    expiry_epoch_sec: int,
    strike: float,
    opt_type: str,
    lot_size: int,
    tick_size: float,
) -> Dict[str, Any]:
    prov = provider_symbol.strip().upper()
    clean_sym = prov.split(":", 1)[1] if ":" in prov else prov
    clean_id_suffix = re.sub(r"[^A-Z0-9]+", "_", clean_sym).strip("_") or "UNKNOWN"
    und_upper = underlying.strip().upper() or clean_sym
    tag = opt_type.strip().upper()
    option_type = "PUT" if tag == "PE" else "CALL"
    safe_pip = float(tick_size) if tick_size and float(tick_size) > 0 else 0.05
    safe_strike = float(strike) if strike and float(strike) > 0 else 0.0
    exp_sec = int(expiry_epoch_sec) if expiry_epoch_sec else 0
    return {
        "id": f"FYERS:OPTIONS:{clean_id_suffix}",
        "symbol": clean_sym,
        "displayName": display_name.strip() or clean_sym,
        "assetCategory": "OPTIONS",
        "baseCurrency": und_upper,
        "quoteCurrency": "INR",
        "dataProvider": "FYERS",
        "productType": "OPTIONS",
        "providerSymbol": prov,
        "providerPair": prov,
        "marginCurrency": "INR",
        "pipSize": safe_pip,
        "pricePrecision": 2,
        "quantityPrecision": 0,
        "isActive": True,
        "feedStatus": "CONNECTED",
        "underlying": und_upper,
        "underlyingSpotSymbol": FYERS_FO_UNDERLYING_TO_SPOT.get(und_upper, und_upper),
        "strike": safe_strike,
        "optionType": option_type,
        "optionTag": "PE" if option_type == "PUT" else "CE",
        "expiryEpochSec": exp_sec,
        "expiryMs": exp_sec * 1000 if exp_sec > 0 else None,
        "lotSize": int(lot_size) if lot_size and int(lot_size) > 0 else 1,
    }


def parse_fyers_nse_fo_csv(
    csv_text: str,
) -> Tuple[
    List[Tuple[str, str, str, int, int, float, str]],
    List[Tuple[str, str, str, int, float, str, int, float]],
]:
    """Parse FYERS public NSE_FO.csv into (futures_rows, option_rows)."""
    futures_rows: List[Tuple[str, str, str, int, int, float, str]] = []
    options_rows: List[Tuple[str, str, str, int, float, str, int, float]] = []
    seen_fut: set[str] = set()
    seen_opt: set[str] = set()

    reader = csv.reader(io.StringIO(csv_text))
    for row in reader:
        if len(row) < 17:
            continue
        prov_sym = row[9].strip().upper()
        if not prov_sym.startswith("NSE:"):
            continue
        disp = row[1].strip() or prov_sym
        seg_type = row[2].strip()
        try:
            lot = int(float(row[3])) if row[3] else 1
        except (TypeError, ValueError):
            lot = 1
        try:
            tick = float(row[4]) if row[4] else 0.05
        except (TypeError, ValueError):
            tick = 0.05
        try:
            exp_sec = int(float(row[8])) if row[8] else 0
        except (TypeError, ValueError):
            exp_sec = 0
        underlying = row[13].strip().upper()
        try:
            strike = float(row[15]) if row[15] else 0.0
        except (TypeError, ValueError):
            strike = 0.0
        opt_type = row[16].strip().upper()

        if prov_sym.endswith("FUT") or (seg_type in ("11", "13") and opt_type not in ("CE", "PE")):
            if prov_sym in seen_fut:
                continue
            seen_fut.add(prov_sym)
            futures_rows.append((prov_sym, disp, underlying, exp_sec, lot, tick, seg_type))
        elif opt_type in ("CE", "PE"):
            if prov_sym in seen_opt:
                continue
            seen_opt.add(prov_sym)
            options_rows.append((prov_sym, disp, underlying, exp_sec, strike, opt_type, lot, tick))

    return futures_rows, options_rows


_FYERS_FO_OPTIONS_INDEX: Optional[List[Tuple[str, str, int, float, str, Dict[str, Any]]]] = None
_FYERS_FO_OPTIONS_BY_KEY: Dict[str, Dict[str, Any]] = {}


def _build_options_index(
    option_rows: Sequence[Tuple[str, str, str, int, float, str, int, float]],
) -> None:
    global _FYERS_FO_OPTIONS_INDEX, _FYERS_FO_OPTIONS_BY_KEY
    indexed: List[Tuple[str, str, int, float, str, Dict[str, Any]]] = []
    by_key: Dict[str, Dict[str, Any]] = {}
    for prov_sym, disp, und, exp_sec, strike, opt_type, lot, tick in option_rows:
        rec = _make_nse_fo_option_record(prov_sym, disp, und, exp_sec, strike, opt_type, lot, tick)
        und_u = rec["underlying"]
        tag = rec["optionTag"]
        strike_str = str(int(strike)) if strike.is_integer() else str(strike)
        blob = f"{rec['symbol']} {rec['displayName']} {und_u} {strike_str} {tag} {rec['providerSymbol']}".lower()
        indexed.append((blob, und_u, int(exp_sec or 0), float(strike or 0.0), tag, rec))
        by_key[rec["id"].upper()] = rec
        by_key[rec["symbol"].upper()] = rec
        by_key[rec["providerSymbol"].upper()] = rec
        by_key[f"OPTION:{rec['symbol'].upper()}"] = rec
        by_key[f"OPTION:{rec['providerSymbol'].upper()}"] = rec
    _FYERS_FO_OPTIONS_INDEX = indexed
    _FYERS_FO_OPTIONS_BY_KEY = by_key


def _ensure_fyers_fo_options_loaded() -> List[Tuple[str, str, int, float, str, Dict[str, Any]]]:
    if _FYERS_FO_OPTIONS_INDEX is None:
        _build_options_index(load_bundled_nse_fo_options())
    return _FYERS_FO_OPTIONS_INDEX or []


def lookup_fyers_option_contract(identifier: str) -> Optional[Dict[str, Any]]:
    """Resolve an NSE F&O option contract descriptor by id, symbol, or providerSymbol."""
    raw = (identifier or "").strip().upper()
    if not raw:
        return None
    _ensure_fyers_fo_options_loaded()
    hit = _FYERS_FO_OPTIONS_BY_KEY.get(raw)
    if hit:
        return dict(hit)
    if raw.startswith("OPTION:NSE:"):
        hit = _FYERS_FO_OPTIONS_BY_KEY.get(raw[7:])
    elif raw.startswith("OPTION:"):
        hit = _FYERS_FO_OPTIONS_BY_KEY.get(raw[7:])
    elif raw.startswith("FYERS:OPTIONS:"):
        hit = _FYERS_FO_OPTIONS_BY_KEY.get(raw[14:])
    return dict(hit) if hit else None


def search_fyers_option_contracts(
    *,
    search: str = "",
    underlying: str = "",
    limit: int = 100,
) -> Dict[str, Any]:
    """Fast multi-token search across all NSE F&O option strikes."""
    rows = _ensure_fyers_fo_options_loaded()
    safe_limit = max(1, min(int(limit or 100), 250))
    und_filter = underlying.strip().upper()
    q_clean = search.strip().lower()
    tokens = [tok for tok in re.split(r"\s+", q_clean) if tok]
    now_sec = int(time.time())

    matches: List[Tuple[Tuple[int, int, int, int, float, str], Dict[str, Any]]] = []
    for blob, und_u, exp_sec, strike, _tag, rec in rows:
        if und_filter and und_u != und_filter:
            continue
        if tokens and not all(tok in blob for tok in tokens):
            continue

        is_expired = 1 if (exp_sec > 0 and exp_sec < now_sec) else 0
        pri_und = _FYERS_FO_PRIORITY_UNDERLYINGS.get(und_u, 99)
        exact_rank = 2
        if tokens:
            t0 = tokens[0].upper()
            sym_u = rec["symbol"]
            if sym_u == t0 or und_u == t0:
                exact_rank = 0
            elif und_u.startswith(t0) or sym_u.startswith(t0):
                exact_rank = 1

        sort_key = (
            exact_rank,
            is_expired,
            exp_sec if exp_sec > 0 else 9_999_999_999,
            pri_und,
            strike,
            rec["symbol"],
        )
        matches.append((sort_key, rec))

    matches.sort(key=lambda item: item[0])
    total = len(matches)
    items = [dict(rec) for _k, rec in matches[:safe_limit]]
    return {
        "totalMatches": total,
        "count": len(items),
        "totalCatalog": len(rows),
        "instruments": items,
    }


def build_fyers_catalog(
    nse_rows: Optional[Sequence[Tuple[str, str, str, float, bool, str]]] = None,
    fo_futures_rows: Optional[Sequence[Tuple[str, str, str, int, int, float, str]]] = None,
) -> List[Dict[str, Any]]:
    """Build complete FYERS catalog combining core benchmark records, NSE CM equities/indices, and NSE F&O Futures."""
    catalog: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_provider_syms: set[str] = set()
    seen_unique_keys: set[Tuple[str, str]] = set()

    for core in CORE_FYERS_INSTRUMENTS:
        rec = dict(core)
        catalog.append(rec)
        seen_ids.add(rec["id"])
        seen_provider_syms.add(rec["providerSymbol"].upper())
        seen_unique_keys.add((rec["productType"], rec["symbol"].upper()))

    rows = nse_rows if nse_rows is not None else load_bundled_nse_cm_rows()
    for sym, display_name, prov_sym, pip_size, is_idx, series in rows:
        prov_upper = prov_sym.strip().upper()
        if prov_upper in seen_provider_syms:
            continue
        rec = _make_nse_instrument_record(sym, display_name, prov_sym, pip_size, is_idx, series)
        uniq_key = (rec["productType"], rec["symbol"].upper())
        if rec["id"] in seen_ids or uniq_key in seen_unique_keys:
            continue
        seen_ids.add(rec["id"])
        seen_provider_syms.add(prov_upper)
        seen_unique_keys.add(uniq_key)
        catalog.append(rec)

    fut_rows = fo_futures_rows if fo_futures_rows is not None else load_bundled_nse_fo_futures()
    for prov_sym, display_name, underlying, exp_sec, lot_size, tick_size, seg_type in fut_rows:
        prov_upper = prov_sym.strip().upper()
        if prov_upper in seen_provider_syms:
            continue
        rec = _make_nse_fo_future_record(
            prov_sym, display_name, underlying, exp_sec, lot_size, tick_size, seg_type
        )
        uniq_key = (rec["productType"], rec["symbol"].upper())
        if rec["id"] in seen_ids or uniq_key in seen_unique_keys:
            continue
        seen_ids.add(rec["id"])
        seen_provider_syms.add(prov_upper)
        seen_unique_keys.add(uniq_key)
        catalog.append(rec)

    return catalog


ALL_FYERS_INSTRUMENTS: List[Dict[str, Any]] = build_fyers_catalog()


async def fetch_live_nse_fyers_catalog(
    *,
    http_client: Optional[httpx.AsyncClient] = None,
) -> List[Dict[str, Any]]:
    """Fetch fresh NSE CM & F&O symbol masters from FYERS public CSVs with graceful fallback."""
    owns_client = http_client is None
    client = http_client or httpx.AsyncClient(timeout=httpx.Timeout(6.0, connect=3.0))
    try:
        csv_resp = await client.get(FYERS_NSE_CM_CSV_URL, headers={"User-Agent": "Mozilla/5.0"})
        if csv_resp.status_code != 200 or not csv_resp.text.strip():
            return list(ALL_FYERS_INSTRUMENTS)

        index_names: Dict[str, str] = {}
        try:
            idx_resp = await client.get(FYERS_INDEX_HSM_MAP_URL, headers={"User-Agent": "Mozilla/5.0"})
            if idx_resp.status_code == 200:
                payload = idx_resp.json()
                if isinstance(payload, dict):
                    index_names = {str(k): str(v) for k, v in payload.items()}
        except Exception:
            pass

        parsed_rows = parse_fyers_nse_cm_csv(csv_resp.text, index_names=index_names)
        if not parsed_rows:
            return list(ALL_FYERS_INSTRUMENTS)

        live_fo_futures: Optional[List[Tuple[str, str, str, int, int, float, str]]] = None
        try:
            fo_resp = await client.get(FYERS_NSE_FO_CSV_URL, headers={"User-Agent": "Mozilla/5.0"})
            if fo_resp.status_code == 200 and fo_resp.text.strip():
                parsed_futs, parsed_opts = parse_fyers_nse_fo_csv(fo_resp.text)
                if parsed_futs:
                    live_fo_futures = parsed_futs
                if parsed_opts:
                    _build_options_index(parsed_opts)
        except Exception as fo_exc:
            logger.debug("FYERS live NSE_FO fetch skipped/failed, keeping bundled F&O: %s", fo_exc)

        return build_fyers_catalog(parsed_rows, fo_futures_rows=live_fo_futures)
    except Exception as exc:
        logger.warning("FYERS live NSE master fetch failed, falling back to bundled master: %s", exc)
        return list(ALL_FYERS_INSTRUMENTS)
    finally:
        if owns_client:
            await client.aclose()
