"""Shared FYERS symbol normalization and official HSM v1-5 field mappings."""

from __future__ import annotations

import re
from typing import Optional


BSE_INDEX_SYMBOLS = frozenset({"SENSEX", "BANKEX"})
NSE_CORE_INDEX_CODES = frozenset({
    "NIFTY",
    "NIFTY50",
    "BANKNIFTY",
    "NIFTYBANK",
    "FINNIFTY",
    "MIDCPNIFTY",
    "NIFTYNXT50",
    "NIFTYNEXT50",
    "INDIAVIX",
})
_ETF_OR_EQUITY_HINTS = ("BEES", "IETF", "ETF", "QLITY")

EXCH_SEG_DICT: dict[str, str] = {
    "1010": "nse_cm",
    "1011": "nse_fo",
    "1120": "mcx_fo",
    "1210": "bse_cm",
    "1012": "cde_fo",
    "1211": "bse_fo",
    "1212": "bcs_fo",
    "1020": "nse_com",
}

DATA_VAL: tuple[str, ...] = (
    "ltp",
    "vol_traded_today",
    "last_traded_time",
    "exch_feed_time",
    "bid_size",
    "ask_size",
    "bid_price",
    "ask_price",
    "last_traded_qty",
    "tot_buy_qty",
    "tot_sell_qty",
    "avg_trade_price",
    "OI",
    "low_price",
    "high_price",
    "Yhigh",
    "Ylow",
    "lower_ckt",
    "upper_ckt",
    "open_price",
    "prev_close_price",
    "type",
    "symbol",
)

INDEX_VAL: tuple[str, ...] = (
    "ltp",
    "prev_close_price",
    "exch_feed_time",
    "high_price",
    "low_price",
    "open_price",
    "type",
    "symbol",
)

LITE_VAL: tuple[str, ...] = ("ltp", "symbol", "type")

DEPTH_VAL: tuple[str, ...] = (
    "bid_price1",
    "bid_price2",
    "bid_price3",
    "bid_price4",
    "bid_price5",
    "ask_price1",
    "ask_price2",
    "ask_price3",
    "ask_price4",
    "ask_price5",
    "bid_size1",
    "bid_size2",
    "bid_size3",
    "bid_size4",
    "bid_size5",
    "ask_size1",
    "ask_size2",
    "ask_size3",
    "ask_size4",
    "ask_size5",
    "bid_order1",
    "bid_order2",
    "bid_order3",
    "bid_order4",
    "bid_order5",
    "ask_order1",
    "ask_order2",
    "ask_order3",
    "ask_order4",
    "ask_order5",
    "type",
    "symbol",
)

INDEX_HSM_DICT: dict[str, str] = {
    "NSE:NIFTY50-INDEX": "Nifty 50",
    "NSE:NIFTYBANK-INDEX": "Nifty Bank",
    "NSE:FINNIFTY-INDEX": "Nifty Fin Service",
    "NSE:MIDCPNIFTY-INDEX": "NIFTY MID SELECT",
    "NSE:NIFTYNEXT50-INDEX": "Nifty Next 50",
    "NSE:NIFTYNXT50-INDEX": "Nifty Next 50",
    "NSE:NIFTY100-INDEX": "Nifty 100",
    "NSE:NIFTY200-INDEX": "Nifty 200",
    "NSE:NIFTY500-INDEX": "Nifty 500",
    "NSE:NIFTYIT-INDEX": "Nifty IT",
    "NSE:NIFTYPHARMA-INDEX": "Nifty Pharma",
    "NSE:NIFTYAUTO-INDEX": "Nifty Auto",
    "NSE:NIFTYFMCG-INDEX": "Nifty FMCG",
    "NSE:NIFTYMETAL-INDEX": "Nifty Metal",
    "NSE:NIFTYENERGY-INDEX": "Nifty Energy",
    "NSE:NIFTYINFRA-INDEX": "Nifty Infra",
    "NSE:NIFTYREALTY-INDEX": "Nifty Realty",
    "NSE:NIFTYPSUBANK-INDEX": "Nifty PSU Bank",
    "NSE:NIFTYPVTBANK-INDEX": "Nifty Pvt Bank",
    "NSE:INDIAVIX-INDEX": "India VIX",
    "BSE:SENSEX-INDEX": "SENSEX",
    "BSE:BANKEX-INDEX": "BANKEX",
}


def normalize_fyers_symbol(symbol: str, provider_symbol: Optional[str] = None) -> str:
    """Resolve canonical FYERS REST/WebSocket ticker (e.g., NSE:BAJFINANCE-EQ, BSE:SENSEX-INDEX)."""
    candidate = (provider_symbol or "").strip()
    if ":" in candidate and any(candidate.startswith(prefix) for prefix in ("NSE:", "BSE:", "MCX:", "NCDEX:", "CDS:")):
        return candidate

    raw = symbol.strip().upper()
    if any(raw.startswith(prefix) for prefix in ("NSE:", "BSE:", "MCX:", "NCDEX:", "CDS:")):
        return raw

    compact = raw.replace(" ", "")
    if compact in BSE_INDEX_SYMBOLS:
        return f"BSE:{compact}-INDEX"
    # Preserve NSE F&O derivative tickers (Futures & Options strikes like NIFTY26DECFUT / NIFTY26D0125700CE)
    if re.match(r"^[A-Z0-9&.-]+?(?:\d{2}[A-Z0-9]{3})(?:FUT|(?:\d+(?:\.\d+)?)(?:CE|PE))$", compact) or (
        len(compact) > 6 and compact.endswith("FUT")
    ):
        return f"NSE:{compact}"
    mapped = "NIFTYBANK" if compact == "BANKNIFTY" else ("NIFTY50" if compact == "NIFTY" else compact)
    has_equity_hint = any(hint in compact for hint in _ETF_OR_EQUITY_HINTS)
    is_explicit_index = (
        not has_equity_hint
        and (
            compact in NSE_CORE_INDEX_CODES
            or compact.endswith("INDEX")
            or f"NSE:{mapped}-INDEX" in INDEX_HSM_DICT
            or f"NSE:{compact}-INDEX" in INDEX_HSM_DICT
        )
    )
    if is_explicit_index:
        return f"NSE:{mapped}-INDEX"
    return f"NSE:{compact}-EQ"
