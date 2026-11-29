"""Multi-symbol Orderflow Signal Screener & NSE Footprint Recorder Status."""

from __future__ import annotations

import asyncio
import time
from datetime import datetime, timezone
from typing import Any

import httpx

from app.market_data.binance.client import (
    BinanceRestRateLimitError,
    _check_binance_rest_response,
    is_binance_rest_in_cooldown,
)

CRYPTO_SCAN_SYMBOLS: tuple[str, ...] = (
    "BTCUSDT",
    "ETHUSDT",
    "SOLUSDT",
    "XRPUSDT",
    "BNBUSDT",
    "DOGEUSDT",
    "ADAUSDT",
    "LINKUSDT",
    "AVAXUSDT",
    "SUIUSDT",
)

NSE_SCAN_SYMBOLS: tuple[str, ...] = (
    "NIFTY",
    "BANKNIFTY",
    "RELIANCE",
    "HDFCBANK",
    "ICICIBANK",
    "INFY",
    "TCS",
    "SBIN",
    "AXISBANK",
    "LT",
    "TATAMOTORS",
    "BHARTIARTL",
)

_ORDERFLOW_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CACHE_TTL_SEC = 35.0


def _median(vals: list[float], default: float = 0.0) -> float:
    clean = sorted(v for v in vals if v > 0)
    if not clean:
        return default
    return clean[len(clean) // 2]


def analyze_candle_sequence_orderflow(
    *,
    symbol: str,
    instrument_id: str,
    market: str,
    bars: list[dict[str, Any]],
    bid_ask_wall: dict[str, Any] | None = None,
    provenance: str = "OHLCV_DELTA_EST",
) -> dict[str, Any]:
    """Analyze a sequence of recent 1m bars for orderflow signals."""
    if not bars:
        return {
            "symbol": symbol,
            "instrumentId": instrument_id,
            "market": market,
            "lastPrice": 0.0,
            "changePct": 0.0,
            "barDelta": 0.0,
            "deltaPct": 0.0,
            "cvd": 0.0,
            "paceRatio": 0.0,
            "buyPct": 50.0,
            "wallSide": None,
            "wallPrice": None,
            "wallQty": 0.0,
            "signals": [],
            "bias": "NEUTRAL",
            "score": 0,
            "provenance": provenance,
        }

    vols = [max(0.0, float(b.get("volume") or 0.0)) for b in bars]
    med_vol = _median(vols, default=1.0) or 1.0

    deltas: list[float] = []
    cvd_series: list[float] = []
    cum = 0.0
    for b in bars:
        vol = max(0.0, float(b.get("volume") or 0.0))
        if "takerBuyVol" in b and b["takerBuyVol"] is not None:
            buy_v = max(0.0, float(b["takerBuyVol"]))
            sell_v = max(0.0, vol - buy_v)
            d = buy_v - sell_v
        else:
            hi = float(b.get("high") or 0.0)
            lo = float(b.get("low") or 0.0)
            op = float(b.get("open") or 0.0)
            cl = float(b.get("close") or 0.0)
            rng = hi - lo
            factor = max(-1.0, min(1.0, ((cl - op) / rng) * 0.8 + ((2 * cl - hi - lo) / rng) * 0.2)) if rng > 1e-12 else (0.4 if cl >= op else -0.4)
            d = vol * factor
        deltas.append(d)
        cum += d
        cvd_series.append(cum)

    last_bar = bars[-1]
    first_bar = bars[0]
    last_close = float(last_bar.get("close") or 0.0)
    first_open = float(first_bar.get("open") or last_close or 1.0)
    change_pct = ((last_close - first_open) / first_open) * 100.0 if first_open > 0 else 0.0

    last_vol = vols[-1]
    last_delta = deltas[-1]
    delta_pct = (last_delta / last_vol) * 100.0 if last_vol > 0 else 0.0
    buy_pct = max(0.0, min(100.0, 50.0 + delta_pct * 0.5))
    pace_ratio = last_vol / med_vol if med_vol > 0 else 0.0

    signals: list[dict[str, str]] = []
    score = 0

    # 1. Stacked / Sustained Imbalance across latest 3 bars
    recent_deltas = deltas[-3:]
    recent_vols = vols[-3:]
    if len(recent_deltas) == 3:
        buy_streak = all(recent_vols[i] > 0 and (recent_deltas[i] / recent_vols[i]) >= 0.22 for i in range(3))
        sell_streak = all(recent_vols[i] > 0 and (recent_deltas[i] / recent_vols[i]) <= -0.22 for i in range(3))
        if buy_streak:
            signals.append({"code": "STACKED_BUY_IMBALANCE", "label": "Stacked Buy Imbalance", "side": "BULLISH"})
            score += 32
        elif sell_streak:
            signals.append({"code": "STACKED_SELL_IMBALANCE", "label": "Stacked Sell Imbalance", "side": "BEARISH"})
            score += 32

    # 2. Absorption (high volume spike + opposing delta / wick rejection on narrow body)
    hi = float(last_bar.get("high") or 0.0)
    lo = float(last_bar.get("low") or 0.0)
    op = float(last_bar.get("open") or 0.0)
    rng = max(1e-12, hi - lo)
    body_ratio = abs(last_close - op) / rng
    if pace_ratio >= 1.6 and body_ratio <= 0.45:
        if last_delta < 0 and last_close >= (lo + rng * 0.48):
            signals.append({"code": "BUY_ABSORPTION", "label": "Bid Absorption", "side": "BULLISH"})
            score += 28
        elif last_delta > 0 and last_close <= (lo + rng * 0.52):
            signals.append({"code": "SELL_ABSORPTION", "label": "Ask Absorption", "side": "BEARISH"})
            score += 28

    # 3. CVD Divergence across first half vs second half of window
    if len(bars) >= 10:
        mid = len(bars) // 2
        p_early_hi = max(float(b.get("high") or 0.0) for b in bars[:mid])
        p_late_hi = max(float(b.get("high") or 0.0) for b in bars[mid:])
        c_early_hi = max(cvd_series[:mid])
        c_late_hi = max(cvd_series[mid:])
        p_early_lo = min(float(b.get("low") or 0.0) for b in bars[:mid])
        p_late_lo = min(float(b.get("low") or 0.0) for b in bars[mid:])
        c_early_lo = min(cvd_series[:mid])
        c_late_lo = min(cvd_series[mid:])
        if p_late_hi > p_early_hi and c_late_hi < c_early_hi:
            signals.append({"code": "CVD_BEARISH_DIV", "label": "CVD Bearish Div", "side": "BEARISH"})
            score += 26
        elif p_late_lo < p_early_lo and c_late_lo > c_early_lo:
            signals.append({"code": "CVD_BULLISH_DIV", "label": "CVD Bullish Div", "side": "BULLISH"})
            score += 26

    # 4. Pace Burst
    if pace_ratio >= 2.0:
        pace_side = "BULLISH" if last_delta >= 0 else "BEARISH"
        signals.append({"code": "PACE_BURST", "label": f"Pace Burst {pace_ratio:.1f}x", "side": pace_side})
        score += 18

    # 5. Resting L2 Liquidity Wall
    wall_side = None
    wall_price = None
    wall_qty = 0.0
    if bid_ask_wall and float(bid_ask_wall.get("qty") or 0.0) > 0:
        wall_side = str(bid_ask_wall.get("side") or "")
        wall_price = float(bid_ask_wall.get("price") or 0.0)
        wall_qty = float(bid_ask_wall.get("qty") or 0.0)
        signals.append({
            "code": "LIQUIDITY_WALL",
            "label": f"{wall_side} Wall",
            "side": "BULLISH" if wall_side == "BID" else "BEARISH",
        })
        score += 22

    bull_pts = sum(1 for s in signals if s["side"] == "BULLISH")
    bear_pts = sum(1 for s in signals if s["side"] == "BEARISH")
    bias = "BULLISH" if bull_pts > bear_pts else "BEARISH" if bear_pts > bull_pts else ("BULLISH" if last_delta > 0 else "BEARISH" if last_delta < 0 else "NEUTRAL")

    return {
        "symbol": symbol,
        "instrumentId": instrument_id,
        "market": market,
        "lastPrice": round(last_close, 4),
        "changePct": round(change_pct, 2),
        "barDelta": round(last_delta, 2),
        "deltaPct": round(delta_pct, 1),
        "cvd": round(cum, 2),
        "paceRatio": round(pace_ratio, 2),
        "buyPct": round(buy_pct, 1),
        "wallSide": wall_side,
        "wallPrice": wall_price,
        "wallQty": round(wall_qty, 3),
        "signals": signals,
        "bias": bias,
        "score": score + (10 if abs(delta_pct) >= 35 else 0),
        "provenance": provenance,
    }


async def _fetch_binance_symbol_snapshot(
    client: httpx.AsyncClient,
    symbol: str,
    sem: asyncio.Semaphore | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
    if is_binance_rest_in_cooldown("SPOT"):
        return [], None
    kline_url = f"https://data-api.binance.vision/api/v3/klines?symbol={symbol}&interval=1m&limit=24"
    depth_url = f"https://data-api.binance.vision/api/v3/depth?symbol={symbol}&limit=20"
    if sem is not None:
        async with sem:
            if is_binance_rest_in_cooldown("SPOT"):
                return [], None
            k_res, d_res = await asyncio.gather(
                client.get(kline_url),
                client.get(depth_url),
                return_exceptions=True,
            )
    else:
        k_res, d_res = await asyncio.gather(
            client.get(kline_url),
            client.get(depth_url),
            return_exceptions=True,
        )
    bars: list[dict[str, Any]] = []
    if not isinstance(k_res, Exception):
        try:
            _check_binance_rest_response(k_res, "SPOT")
            for row in k_res.json():
                bars.append({
                    "open": float(row[1]),
                    "high": float(row[2]),
                    "low": float(row[3]),
                    "close": float(row[4]),
                    "volume": float(row[5]),
                    "takerBuyVol": float(row[9]),
                })
        except BinanceRestRateLimitError:
            return [], None
        except Exception:
            pass
    wall: dict[str, Any] | None = None
    if not isinstance(d_res, Exception):
        try:
            _check_binance_rest_response(d_res, "SPOT")
            book = d_res.json()
            bids = [(float(p), float(q)) for p, q in book.get("bids", [])]
            asks = [(float(p), float(q)) for p, q in book.get("asks", [])]
            all_q = [q for _, q in bids + asks]
            avg_q = sum(all_q) / len(all_q) if all_q else 0.0
            best_bid = max(bids, key=lambda x: x[1], default=(0.0, 0.0))
            best_ask = max(asks, key=lambda x: x[1], default=(0.0, 0.0))
            if best_bid[1] >= best_ask[1] and best_bid[1] >= avg_q * 2.3 and best_bid[1] > 0:
                wall = {"side": "BID", "price": best_bid[0], "qty": best_bid[1]}
            elif best_ask[1] >= avg_q * 2.3 and best_ask[1] > 0:
                wall = {"side": "ASK", "price": best_ask[0], "qty": best_ask[1]}
        except BinanceRestRateLimitError:
            return bars, None
        except Exception:
            pass
    return bars, wall


async def scan_orderflow_signals(
    *,
    market: str = "CRYPTO",
    signal_filter: str = "ALL",
    refresh: bool = False,
    market_service: Any = None,
    db: Any = None,
) -> dict[str, Any]:
    """Scan watched Crypto or NSE symbols for live orderflow signals & recorder stats."""
    norm_market = "NSE" if str(market).upper() == "NSE" else "CRYPTO"
    cache_key = f"{norm_market}"
    now_mono = time.monotonic()

    # Recorder status from SQLite footprint_candle_status
    nse_recorded_candles = 0
    nse_recorded_symbols: list[str] = []
    if db is not None and getattr(db, "_conn", None) is not None:
        try:
            async with db._lock:
                cur = await db._conn.execute(
                    "SELECT instrument_id, COUNT(*) FROM footprint_candle_status "
                    "WHERE provider = 'FYERS' OR instrument_id LIKE 'FYERS:%' "
                    "GROUP BY instrument_id"
                )
                rows = await cur.fetchall()
                for inst_id, cnt in rows:
                    nse_recorded_candles += int(cnt or 0)
                    nse_recorded_symbols.append(str(inst_id))
        except Exception:
            pass

    cached = _ORDERFLOW_CACHE.get(cache_key)
    items: list[dict[str, Any]] | None = None
    if not refresh and cached and (now_mono - cached[0]) < _CACHE_TTL_SEC:
        items = cached[1]["items"]

    if items is None:
        items = []
        if norm_market == "CRYPTO":
            # Pull in-memory footprint/candles first, backfill missing from Binance live taker klines
            missing: list[str] = []
            for sym in CRYPTO_SCAN_SYMBOLS:
                inst_id = f"BINANCE:SPOT:{sym}"
                mem_fp = (
                    market_service.footprint_engine.get_candles(instrument_id=inst_id, timeframe="1m")[-24:]
                    if market_service is not None and getattr(market_service, "footprint_engine", None) is not None
                    else []
                )
                if len(mem_fp) >= 6:
                    bars = [
                        {
                            "open": float(c.get("open") or c.get("close") or 0),
                            "high": float(c.get("high") or c.get("close") or 0),
                            "low": float(c.get("low") or c.get("close") or 0),
                            "close": float(c.get("close") or 0),
                            "volume": float(c.get("totalVolume") or 0),
                            "takerBuyVol": float(c.get("totalAskVolume") or 0),
                        }
                        for c in mem_fp
                    ]
                    items.append(
                        analyze_candle_sequence_orderflow(
                            symbol=sym,
                            instrument_id=inst_id,
                            market="CRYPTO",
                            bars=bars,
                            provenance="LIVE_FOOTPRINT_STREAM",
                        )
                    )
                else:
                    missing.append(sym)

            if missing and not is_binance_rest_in_cooldown("SPOT"):
                try:
                    sem = asyncio.Semaphore(3)
                    async with httpx.AsyncClient(timeout=8.0) as client:
                        results = await asyncio.gather(
                            *(_fetch_binance_symbol_snapshot(client, sym, sem=sem) for sym in missing),
                            return_exceptions=True,
                        )
                        for sym, res in zip(missing, results):
                            if isinstance(res, Exception):
                                continue
                            bars, wall = res
                            if bars:
                                items.append(
                                    analyze_candle_sequence_orderflow(
                                        symbol=sym,
                                        instrument_id=f"BINANCE:SPOT:{sym}",
                                        market="CRYPTO",
                                        bars=bars,
                                        bid_ask_wall=wall,
                                        provenance="BINANCE_TAKER_LIVE",
                                    )
                                )
                except Exception:
                    pass
        else:
            # NSE: scan DB/in-memory Fyers footprint candles + stored 1m/5m candles
            for sym in NSE_SCAN_SYMBOLS:
                is_idx = sym in ("NIFTY", "BANKNIFTY", "FINNIFTY")
                inst_id = f"FYERS:INDEX:{sym}50" if sym == "NIFTY" else (f"FYERS:INDEX:{sym}" if is_idx else f"FYERS:EQUITY:{sym}-EQ")
                mem_fp = (
                    market_service.footprint_engine.get_candles(instrument_id=inst_id, timeframe="1m")[-24:]
                    if market_service is not None and getattr(market_service, "footprint_engine", None) is not None
                    else []
                )
                bars: list[dict[str, Any]] = []
                prov = "FYERS_SESSION_FOOTPRINT"
                if len(mem_fp) >= 3:
                    bars = [
                        {
                            "open": float(c.get("open") or c.get("close") or 0),
                            "high": float(c.get("high") or c.get("close") or 0),
                            "low": float(c.get("low") or c.get("close") or 0),
                            "close": float(c.get("close") or 0),
                            "volume": float(c.get("totalVolume") or 0),
                            "takerBuyVol": float(c.get("totalAskVolume") or 0),
                        }
                        for c in mem_fp
                    ]
                elif db is not None and getattr(db, "_conn", None) is not None:
                    try:
                        async with db._lock:
                            cur = await db._conn.execute(
                                "SELECT open, high, low, close, volume FROM candles "
                                "WHERE (instrument_id = ? OR symbol = ?) AND timeframe IN ('1m','5m') "
                                "ORDER BY open_time_ms DESC LIMIT 24",
                                (inst_id, sym),
                            )
                            rows = await cur.fetchall()
                            for op, hi, lo, cl, vol in reversed(rows):
                                bars.append({
                                    "open": float(op),
                                    "high": float(hi),
                                    "low": float(lo),
                                    "close": float(cl),
                                    "volume": float(vol or 0),
                                })
                        prov = "NSE_OHLCV_DELTA_EST"
                    except Exception:
                        pass
                if bars:
                    items.append(
                        analyze_candle_sequence_orderflow(
                            symbol=sym,
                            instrument_id=inst_id,
                            market="NSE",
                            bars=bars,
                            provenance=prov,
                        )
                    )

        items.sort(key=lambda x: (-int(x.get("score") or 0), -abs(float(x.get("deltaPct") or 0))))
        if items:
            _ORDERFLOW_CACHE[cache_key] = (now_mono, {"items": items})

    norm_filter = str(signal_filter or "ALL").upper()
    if norm_filter != "ALL":
        filtered = [
            it for it in items
            if any(norm_filter in str(sig.get("code") or "") for sig in it.get("signals", []))
        ]
    else:
        filtered = list(items)

    return {
        "market": norm_market,
        "signalFilter": norm_filter,
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "items": filtered,
        "summary": {
            "scannedCount": len(items),
            "signalsCount": sum(1 for it in items if len(it.get("signals", [])) > 0),
            "bullishCount": sum(1 for it in items if it.get("bias") == "BULLISH"),
            "bearishCount": sum(1 for it in items if it.get("bias") == "BEARISH"),
            "nseRecordedCandles": nse_recorded_candles,
            "nseRecordedSymbols": len(nse_recorded_symbols),
        },
        "status": "OK" if items else "EMPTY",
    }
