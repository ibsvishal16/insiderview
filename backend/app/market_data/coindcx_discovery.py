"""CoinDCX Spot & Futures Dynamic Instrument Discovery Adapters.

Uses official public CoinDCX REST endpoints (no API keys or secrets required):
- Spot Active Markets: GET https://api.coindcx.com/exchange/v1/markets
- Spot Market Details: GET https://api.coindcx.com/exchange/v1/markets_details
- Spot Ticker (optional metadata): GET https://api.coindcx.com/exchange/ticker
- Futures Active Instruments: GET https://api.coindcx.com/exchange/v1/derivatives/futures/data/active_instruments
- Futures Instrument Details: GET https://api.coindcx.com/exchange/v1/derivatives/futures/data/instrument
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import math
from typing import Any, Literal

import httpx
from pydantic import BaseModel, Field

from app.diagnostics import log_event

COINDCX_API_BASE_URL = "https://api.coindcx.com"
DEFAULT_HTTP_TIMEOUT_SEC = 15.0
MAX_RETRIES = 3

COINDCX_ALLOWED_SYMBOLS: frozenset[str] = frozenset({
    "BTCUSDT",
    "ETHUSDT",
    "XAUUSDT",
    "ZECUSDT",
    "SOLUSDT",
    "XRPUSDT",
    "CLUSDT",
    "BNBUSDT",
    "1000PEPEUSDT",
    "PEPEUSDT",
    "DOGEUSDT",
    "ENAUSDT",
    "UNIUSDT",
    "SUIUSDT",
    "ADAUSDT",
    "LINKUSDT",
    "AVAXUSDT",
    "AAVEUSDT",
    "PAXGUSDT",
    "ARBUSDT",
    "LTCUSDT",
    "INJUSDT",
    "ONDOUSDT",
})


class NormalizedInstrument(BaseModel):
    """Normalized instrument record preserving provider-specific identity and metadata."""

    id: str = Field(..., description="Composite identity e.g. COINDCX:SPOT:BTCUSDT")
    provider: Literal["COINDCX", "EXNESS_API"]
    product_type: Literal["SPOT", "FUTURES", "FOREX"]
    symbol: str = Field(..., description="Display symbol e.g. BTCUSDT")
    provider_symbol: str = Field(..., description="Original provider symbol e.g. BTCUSDT")
    provider_pair: str = Field(..., description="Original provider pair e.g. B-BTC_USDT")
    display_name: str
    asset_category: Literal["CRYPTO", "FOREX"]
    base_currency: str
    quote_currency: str
    margin_currency: str | None = None
    pip_size: float = Field(..., gt=0)
    price_precision: int = Field(..., ge=0)
    quantity_precision: int = Field(default=4, ge=0)
    is_active: bool = True
    feed_status: str = "DISCOVERED_HTTP"
    last_discovered_at: str
    raw_metadata: dict[str, Any] = Field(default_factory=dict)

    def to_db_row(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "symbol": self.symbol,
            "display_name": self.display_name,
            "asset_category": self.asset_category,
            "base_currency": self.base_currency,
            "quote_currency": self.quote_currency,
            "data_provider": self.provider,
            "product_type": self.product_type,
            "provider_symbol": self.provider_symbol,
            "provider_pair": self.provider_pair,
            "margin_currency": self.margin_currency,
            "pip_size": self.pip_size,
            "price_precision": self.price_precision,
            "quantity_precision": self.quantity_precision,
            "is_active": self.is_active,
            "feed_status": self.feed_status,
            "last_discovered_at": self.last_discovered_at,
            "provider_metadata_json": json.dumps(self.raw_metadata, ensure_ascii=False),
        }


class DiscoveryStatusSummary(BaseModel):
    """Tracks the latest discovery status for Spot and Futures catalogs."""

    status: Literal["NEVER_RUN", "OK", "PARTIAL", "STALE", "FAILED"] = "NEVER_RUN"
    spot_active_count: int = 0
    futures_usdt_count: int = 0
    futures_inr_count: int = 0
    futures_active_count: int = 0
    forex_count: int = 20
    last_Attempt_at: str | None = None
    last_success_at: str | None = None
    error_message: str | None = None


async def _fetch_json_with_retries(
    client: httpx.AsyncClient,
    url: str,
    params: dict[str, Any] | None = None,
    max_retries: int = MAX_RETRIES,
) -> Any:
    last_exc: Exception | None = None
    for attempt in range(max_retries):
        try:
            resp = await client.get(url, params=params)
            if resp.status_code == 429 or resp.status_code >= 500:
                raise httpx.HTTPStatusError(
                    f"Transient HTTP {resp.status_code} from {url}",
                    request=resp.request,
                    response=resp,
                )
            resp.raise_for_status()
            return resp.json()
        except Exception as exc:
            last_exc = exc
            if attempt + 1 < max_retries:
                backoff_sec = 0.25 * (2**attempt)
                await asyncio.sleep(backoff_sec)
    assert last_exc is not None
    raise last_exc


def _infer_pip_size(step: Any, price_precision: int) -> float:
    try:
        step_val = float(step)
        if math.isfinite(step_val) and step_val > 0:
            return step_val
    except (TypeError, ValueError):
        pass
    if price_precision > 0:
        return round(10 ** (-price_precision), price_precision)
    return 1.0


def _infer_precision_from_increment(increment: Any, default_prec: int = 2) -> int:
    try:
        val = float(increment)
        if not math.isfinite(val) or val <= 0:
            return default_prec
        if val >= 1:
            return 0
        s = f"{val:.10f}".rstrip("0")
        if "." in s:
            return len(s.split(".")[1])
        return default_prec
    except (TypeError, ValueError):
        return default_prec


class CoinDCXSpotAdapter:
    """Discovers all active Spot instruments from CoinDCX public market endpoints."""

    def __init__(self, base_url: str = COINDCX_API_BASE_URL) -> None:
        self.base_url = base_url.rstrip("/")

    async def discover_instruments(
        self,
        client: httpx.AsyncClient | None = None,
        *,
        include_ticker: bool = False,
        allowed_symbols: frozenset[str] | set[str] | None = None,
    ) -> list[NormalizedInstrument]:
        own_client = client is None
        http = client or httpx.AsyncClient(timeout=DEFAULT_HTTP_TIMEOUT_SEC)
        now_iso = datetime.now(timezone.utc).isoformat()
        try:
            markets_url = f"{self.base_url}/exchange/v1/markets"
            details_url = f"{self.base_url}/exchange/v1/markets_details"

            markets_raw, details_raw = await asyncio.gather(
                _fetch_json_with_retries(http, markets_url),
                _fetch_json_with_retries(http, details_url),
            )

            if not isinstance(markets_raw, list) or not isinstance(details_raw, list):
                raise ValueError("Malformed CoinDCX Spot discovery response: expected JSON lists")

            active_market_names = {
                str(m).strip().upper()
                for m in markets_raw
                if isinstance(m, str) and m.strip()
            }

            ticker_map: dict[str, dict[str, Any]] = {}
            if include_ticker:
                try:
                    ticker_raw = await _fetch_json_with_retries(
                        http, f"{self.base_url}/exchange/ticker"
                    )
                    if isinstance(ticker_raw, list):
                        for item in ticker_raw:
                            if isinstance(item, dict) and isinstance(item.get("market"), str):
                                ticker_map[item["market"].strip().upper()] = item
                except Exception:
                    # Optional ticker enrichment failure must not fail discovery
                    pass

            discovered_by_id: dict[str, NormalizedInstrument] = {}

            for item in details_raw:
                if not isinstance(item, dict):
                    continue
                status_val = str(item.get("status", "")).strip().lower()
                if status_val != "active":
                    continue

                raw_symbol = str(
                    item.get("coindcx_name") or item.get("symbol") or ""
                ).strip().upper()
                pair = str(item.get("pair") or "").strip()
                if not raw_symbol or not pair:
                    continue

                if allowed_symbols is not None and raw_symbol not in allowed_symbols:
                    continue

                if active_market_names and raw_symbol not in active_market_names:
                    # Only include instruments confirmed active
                    pass

                # Note: CoinDCX markets_details uses:
                # - target_currency_short_name for the traded base asset (e.g. BTC in BTCUSDT, CELO in CELOINR)
                # - base_currency_short_name for the quote currency (e.g. USDT in BTCUSDT, INR in CELOINR)
                base_asset = str(item.get("target_currency_short_name") or "").strip().upper()
                quote_asset = str(item.get("base_currency_short_name") or "").strip().upper()
                if not base_asset or not quote_asset:
                    continue

                base_name = str(item.get("target_currency_name") or base_asset).strip()
                quote_name = str(item.get("base_currency_name") or quote_asset).strip()

                try:
                    price_prec = max(0, int(item.get("base_currency_precision") or 2))
                except (TypeError, ValueError):
                    price_prec = 2

                try:
                    qty_prec = max(0, int(item.get("target_currency_precision") or 4))
                except (TypeError, ValueError):
                    qty_prec = 4

                # Notice: In CoinDCX Spot details, `step` is often the quantity step, while
                # price precision is governed by `base_currency_precision`.
                pip_size = round(10 ** (-price_prec), price_prec) if price_prec > 0 else 1.0
                if pip_size <= 0 or not math.isfinite(pip_size):
                    pip_size = 0.01

                composite_id = f"COINDCX:SPOT:{raw_symbol}"
                meta: dict[str, Any] = {
                    "ecode": item.get("ecode"),
                    "min_quantity": item.get("min_quantity"),
                    "max_quantity": item.get("max_quantity"),
                    "min_notional": item.get("min_notional"),
                    "step": item.get("step"),
                    "order_types": item.get("order_types"),
                }
                if raw_symbol in ticker_map:
                    meta["ticker"] = {
                        "last_price": ticker_map[raw_symbol].get("last_price"),
                        "volume": ticker_map[raw_symbol].get("volume"),
                    }

                discovered_by_id[composite_id] = NormalizedInstrument(
                    id=composite_id,
                    provider="COINDCX",
                    product_type="SPOT",
                    symbol=raw_symbol,
                    provider_symbol=raw_symbol,
                    provider_pair=pair,
                    display_name=f"{base_name} / {quote_name} (Spot)",
                    asset_category="CRYPTO",
                    base_currency=base_asset,
                    quote_currency=quote_asset,
                    margin_currency=None,
                    pip_size=pip_size,
                    price_precision=price_prec,
                    quantity_precision=qty_prec,
                    is_active=True,
                    feed_status="DISCOVERED_SPOT",
                    last_discovered_at=now_iso,
                    raw_metadata=meta,
                )

            if not discovered_by_id:
                raise ValueError("CoinDCX Spot discovery returned 0 active instruments")

            return sorted(discovered_by_id.values(), key=lambda x: x.symbol)
        finally:
            if own_client:
                await http.aclose()


def _parse_futures_pair(pair: str, queried_margin: str) -> tuple[str, str, str]:
    """Extract (display_symbol, base_currency, quote_currency) from a CoinDCX futures pair.

    Example: 'B-BTC_USDT' -> ('BTCUSDT', 'BTC', 'USDT')
             'B-BTC_INR'  -> ('BTCINR', 'BTC', 'INR')
    """
    cleaned = pair.strip()
    if "-" in cleaned:
        _, rest = cleaned.split("-", 1)
    else:
        rest = cleaned

    if "_" in rest:
        base_part, quote_part = rest.split("_", 1)
        base_cur = base_part.strip().upper()
        quote_cur = quote_part.strip().upper()
    else:
        base_cur = rest.strip().upper()
        quote_cur = queried_margin.strip().upper()

    display_sym = f"{base_cur}{quote_cur}"
    return display_sym, base_cur, quote_cur


class CoinDCXFuturesAdapter:
    """Discovers all active Futures instruments from CoinDCX public derivatives endpoints."""

    def __init__(self, base_url: str = COINDCX_API_BASE_URL) -> None:
        self.base_url = base_url.rstrip("/")

    async def fetch_instrument_details(
        self,
        pair: str,
        margin_currency: str = "USDT",
        client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any] | None:
        own_client = client is None
        http = client or httpx.AsyncClient(timeout=DEFAULT_HTTP_TIMEOUT_SEC)
        try:
            url = f"{self.base_url}/exchange/v1/derivatives/futures/data/instrument"
            payload = await _fetch_json_with_retries(
                http,
                url,
                params={
                    "pair": pair,
                    "margin_currency_short_name": margin_currency,
                },
            )
            if isinstance(payload, dict) and isinstance(payload.get("instrument"), dict):
                return payload["instrument"]
            return None
        except Exception:
            return None
        finally:
            if own_client:
                await http.aclose()

    async def discover_instruments(
        self,
        client: httpx.AsyncClient | None = None,
        *,
        margin_currencies: tuple[str, ...] = ("USDT", "INR"),
        enrich_pairs: set[str] | None = None,
        allowed_symbols: frozenset[str] | set[str] | None = None,
    ) -> tuple[list[NormalizedInstrument], dict[str, int]]:
        """Discover active CoinDCX Futures instruments across margin currencies (USDT, INR).

        Returns `(instruments, counts_by_margin_query)`.
        """
        own_client = client is None
        http = client or httpx.AsyncClient(timeout=DEFAULT_HTTP_TIMEOUT_SEC)
        now_iso = datetime.now(timezone.utc).isoformat()
        active_url = f"{self.base_url}/exchange/v1/derivatives/futures/data/active_instruments"

        counts_by_margin: dict[str, int] = {}
        discovered_by_id: dict[str, NormalizedInstrument] = {}

        try:
            for margin_cur in margin_currencies:
                raw_list = await _fetch_json_with_retries(
                    http,
                    active_url,
                    params={"margin_currency_short_name[]": margin_cur},
                )
                if not isinstance(raw_list, list):
                    raise ValueError(
                        f"Malformed CoinDCX Futures active_instruments response for {margin_cur}"
                    )

                valid_pairs = [
                    str(p).strip()
                    for p in raw_list
                    if isinstance(p, str) and str(p).strip()
                ]
                counts_by_margin[margin_cur.upper()] = len(valid_pairs)

                for pair in valid_pairs:
                    display_sym, base_cur, quote_cur = _parse_futures_pair(pair, margin_cur)
                    if not base_cur or not quote_cur:
                        continue

                    if allowed_symbols is not None and display_sym.upper() not in allowed_symbols:
                        continue

                    composite_id = f"COINDCX:FUTURES:{display_sym}"
                    if composite_id in discovered_by_id:
                        existing = discovered_by_id[composite_id]
                        margins = list(
                            existing.raw_metadata.get("supported_margin_currencies", [])
                        )
                        if margin_cur.upper() not in margins:
                            margins.append(margin_cur.upper())
                            existing.raw_metadata["supported_margin_currencies"] = margins
                        continue

                    details: dict[str, Any] | None = None
                    if enrich_pairs and pair in enrich_pairs:
                        details = await self.fetch_instrument_details(
                            pair, margin_cur, client=http
                        )

                    if details:
                        status_val = str(details.get("status", "active")).strip().lower()
                        if status_val != "active":
                            continue
                        price_inc = details.get("price_increment", 0.01)
                        qty_inc = details.get("quantity_increment", 0.001)
                        price_prec = _infer_precision_from_increment(price_inc, 2)
                        qty_prec = _infer_precision_from_increment(qty_inc, 3)
                        pip_size = _infer_pip_size(price_inc, price_prec)
                        settle_cur = str(
                            details.get("settle_currency_short_name") or quote_cur
                        ).upper()
                    else:
                        sym_upper = display_sym.upper()
                        if sym_upper.startswith("1000000"):
                            price_prec = 7
                        elif sym_upper.startswith("1000"):
                            price_prec = 6
                        elif any(token in sym_upper for token in ("PEPE", "SHIB", "BONK", "FLOKI", "LUNC", "CAT", "SATS", "RATS", "MOG", "XEC", "CHEEMS")):
                            price_prec = 6
                        else:
                            price_prec = 2 if quote_cur in ("USDT", "INR") else 4
                        qty_prec = 3
                        pip_size = round(10 ** (-price_prec), price_prec)
                        settle_cur = quote_cur

                    meta: dict[str, Any] = {
                        "pair": pair,
                        "product_code": "f",
                        "supported_margin_currencies": [margin_cur.upper()],
                    }
                    if details:
                        meta["contract_details"] = {
                            "kind": details.get("kind"),
                            "settlement": details.get("settlement"),
                            "max_leverage_long": details.get("max_leverage_long"),
                            "max_leverage_short": details.get("max_leverage_short"),
                            "unit_contract_value": details.get("unit_contract_value"),
                            "price_increment": details.get("price_increment"),
                            "quantity_increment": details.get("quantity_increment"),
                        }

                    discovered_by_id[composite_id] = NormalizedInstrument(
                        id=composite_id,
                        provider="COINDCX",
                        product_type="FUTURES",
                        symbol=display_sym,
                        provider_symbol=display_sym,
                        provider_pair=pair,
                        display_name=f"{base_cur} / {quote_cur} Perpetual Futures",
                        asset_category="CRYPTO",
                        base_currency=base_cur,
                        quote_currency=quote_cur,
                        margin_currency=settle_cur,
                        pip_size=pip_size,
                        price_precision=price_prec,
                        quantity_precision=qty_prec,
                        is_active=True,
                        feed_status="DISCOVERED_FUTURES",
                        last_discovered_at=now_iso,
                        raw_metadata=meta,
                    )

            if not discovered_by_id:
                raise ValueError("CoinDCX Futures discovery returned 0 active instruments")

            return (
                sorted(discovered_by_id.values(), key=lambda x: x.symbol),
                counts_by_margin,
            )
        finally:
            if own_client:
                await http.aclose()
