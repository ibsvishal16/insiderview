"""Dual-mode Gemini AI Assistant supporting both Gemini API Key and Normal (zero-key) usage."""

from __future__ import annotations

import re
from typing import Any

import httpx

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
SUPPORTED_GEMINI_MODELS: tuple[str, ...] = (
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.0-flash",
)

_PY_BLOCK_RE = re.compile(r"```(?:python|py)?\s*\n(.*?)```", re.DOTALL | re.IGNORECASE)


def mask_api_key(key: str | None) -> str:
    clean = str(key or "").strip()
    if len(clean) <= 8:
        return "••••" if clean else ""
    return f"{clean[:4]}••••••••{clean[-4:]}"


def extract_python_code_block(text: str) -> str | None:
    if not text:
        return None
    match = _PY_BLOCK_RE.search(text)
    if not match:
        return None
    code = match.group(1).strip()
    return code if code else None


def infer_script_mode(code: str | None, fallback: str = "indicator") -> str:
    if code and "backtest(" in code:
        return "backtest"
    return "backtest" if fallback == "backtest" else "indicator"


def _build_system_instruction(chart_context: dict[str, Any] | None) -> str:
    ctx = chart_context or {}
    sym = ctx.get("symbol") or "BTCUSDT"
    tf = ctx.get("timeframe") or "1h"
    ctype = ctx.get("chartType") or "candlestick"
    candles_count = ctx.get("candleCount") or 0
    inds = ", ".join(str(i) for i in (ctx.get("activeIndicators") or [])) or "None"

    return (
        "You are Insiderview AI Assistant, an embedded trading software coach and Python quantitative strategist "
        "inside Insiderview Desktop.\n"
        f"Active Chart Context: Symbol={sym}, Timeframe={tf}, ChartType={ctype}, LoadedCandles={candles_count}, ActiveIndicators=[{inds}].\n\n"
        "Capabilities you help with:\n"
        "1. Software Training: Explain clearly how to use Insiderview Desktop features:\n"
        "   - Chart Types (14 types incl. Candlestick, Heikin Ashi, Renko, Range/Volume/Delta Bars, Footprint, Footprint Intrabar)\n"
        "   - Orderflow Tools (Footprint Settings, POC, Stacked Imbalances, nPOC, Absorption, Unfinished Business, L2 Liquidity Heatmap + anti-spoof Min Wall Age, FRVP/SVP/PVP/AVP)\n"
        "   - Options Terminal (Deribit & FYERS NSE Chains, Greeks, Strategy Payoff, Smart Strike Picker)\n"
        "   - Scanner (11 tools incl. Live Orderflow Screener -> Scan Live, NSE Top Movers, OI/GEX Walls, FII/DII Flow, Sector Rotation, F&O Buildup, Delivery%, F&O Ban)\n"
        "   - Bar Replay, Paper Trading (Buy/Sell widget & Positions drawer), Brokers (FYERS NSE, Exness Forex, zero-key Binance/CoinDCX), Offline Updater, and User Manual (under User Name menu).\n"
        "2. Custom Python Indicators & Strategy Backtesting (Python Studio):\n"
        "   When the user asks for an indicator or trading strategy, ALWAYS provide valid, self-contained Python code wrapped in ```python ... ``` using ONLY our sandbox API (NO imports allowed!):\n"
        "   - Available NumPy arrays: `open`, `high`, `low`, `close`, `volume`, `delta` (real footprint delta when recorded, else signed OHLCV delta), `time`, plus `symbol`, `timeframe`, `np`, `math`, `print()`.\n"
        "   - Vectorized `ta` helpers: `ta.sma(x, n)`, `ta.ema(x, n)`, `ta.wma(x, n)`, `ta.rma(x, n)`, `ta.rsi(x, n)`, `ta.macd(x, fast, slow, signal)`, `ta.bb(x, n, mult)`, `ta.atr(h, l, c, n)`, `ta.vwap(h, l, c, v)`, `ta.supertrend(h, l, c, period, mult)`, `ta.delta(o, h, l, c, v)`, `ta.cvd(o, h, l, c, v)`, `ta.highest(x, n)`, `ta.lowest(x, n)`, `ta.shift(x, n)`, `ta.crossover(a, b)`, `ta.crossunder(a, b)`, `ta.stdev(x, n)`, `ta.zscore(x, n)`.\n"
        "   - Outputs: `plot(arr, name='...', color='#2962FF', width=2, style='solid'|'dashed', overlay=True|False, plot_type='line'|'bar', up_color='#089981', down_color='#F23645')`, `signal(cond, label='...', side='BUY'|'SELL', color='...')`, and `backtest(long_entry=..., long_exit=..., short_entry=..., short_exit=..., stop_loss_pct=..., take_profit_pct=...)`.\n"
        "Keep answers concise, practical, and match the user's language (English or Hinglish)."
    )


def build_normal_mode_reply(
    message: str,
    chart_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Deterministic zero-key assistant providing software training & runnable Python scripts."""
    q = (message or "").strip().lower()
    ctx = chart_context or {}
    sym = str(ctx.get("symbol") or "BTCUSDT")
    tf = str(ctx.get("timeframe") or "1h")

    # 1. Strategy / Indicator Python Code Generation
    if any(k in q for k in ("delta", "histogram")) and any(k in q for k in ("bar", "plot", "indicator", "code", "banao", "script")):
        reply = (
            f"**{sym} ({tf})** ke liye **Delta Bars (Histogram)** Python indicator ready hai. "
            "Neeche **Load in Python Studio** click karke **Run & Plot** dabayein — lower pane me green/red delta histogram bars + 14 EMA plot ho jayenge:\n\n"
            "```python\n"
            "# Delta Bars Indicator (Green/Red Histogram + EMA)\n"
            "bar_delta = delta\n"
            "delta_ema = ta.ema(bar_delta, 14)\n\n"
            "plot(\n"
            "    bar_delta,\n"
            "    name=\"Delta Bars\",\n"
            "    plot_type=\"bar\",\n"
            "    up_color=\"#089981\",\n"
            "    down_color=\"#F23645\",\n"
            "    overlay=False,\n"
            ")\n"
            "plot(delta_ema, name=\"Delta EMA 14\", color=\"#FACC15\", width=2, overlay=False)\n"
            "print(\"Latest Delta:\", round(float(bar_delta[-1]), 2) if len(bar_delta) else 0)\n"
            "```"
        )
        code = extract_python_code_block(reply)
        return {"reply": reply, "suggestedCode": code, "suggestedMode": "indicator"}

    if any(k in q for k in ("ema", "crossover", "moving average", "strategy", "backtest")) and any(k in q for k in ("ema", "cross", "strategy", "backtest", "code", "banao")):
        if "rsi" in q:
            reply = (
                f"**{sym} ({tf})** ke liye **RSI + VWAP Mean Reversion Strategy** ready hai. "
                "Python Studio me **Range** (7D / 30D / 1Y) choose karke **Run & Backtest** karein:\n\n"
                "```python\n"
                "# RSI + VWAP Strategy Backtest\n"
                "rsi_val = ta.rsi(close, 14)\n"
                "vwap_val = ta.vwap(high, low, close, volume)\n\n"
                "plot(vwap_val, name=\"VWAP\", color=\"#38BDF8\", width=2, overlay=True)\n"
                "plot(rsi_val, name=\"RSI 14\", color=\"#A855F7\", width=2, overlay=False)\n\n"
                "long_entry = ta.crossover(rsi_val, 32.0) & (close > vwap_val)\n"
                "long_exit = ta.crossunder(rsi_val, 68.0)\n"
                "short_entry = ta.crossunder(rsi_val, 68.0) & (close < vwap_val)\n"
                "short_exit = ta.crossover(rsi_val, 32.0)\n\n"
                "backtest(\n"
                "    long_entry=long_entry,\n"
                "    long_exit=long_exit,\n"
                "    short_entry=short_entry,\n"
                "    short_exit=short_exit,\n"
                "    stop_loss_pct=2.0,\n"
                "    take_profit_pct=4.0,\n"
                ")\n"
                "```"
            )
            code = extract_python_code_block(reply)
            return {"reply": reply, "suggestedCode": code, "suggestedMode": "backtest"}

        if "bollinger" in q or "bb" in q:
            reply = (
                f"**{sym} ({tf})** ke liye **Bollinger Band Breakout Strategy** ready hai:\n\n"
                "```python\n"
                "# Bollinger Band Breakout Strategy\n"
                "upper, basis, lower = ta.bb(close, period=20, mult=2.0)\n\n"
                "plot(upper, name=\"BB Upper\", color=\"#3B82F6\", width=1, overlay=True)\n"
                "plot(basis, name=\"BB Basis\", color=\"#94A3B8\", width=1, style=\"dashed\", overlay=True)\n"
                "plot(lower, name=\"BB Lower\", color=\"#3B82F6\", width=1, overlay=True)\n\n"
                "long_entry = ta.crossover(close, upper)\n"
                "long_exit = ta.crossunder(close, basis)\n"
                "short_entry = ta.crossunder(close, lower)\n"
                "short_exit = ta.crossover(close, basis)\n\n"
                "backtest(\n"
                "    long_entry=long_entry,\n"
                "    long_exit=long_exit,\n"
                "    short_entry=short_entry,\n"
                "    short_exit=short_exit,\n"
                "    stop_loss_pct=2.5,\n"
                "    take_profit_pct=5.5,\n"
                ")\n"
                "```"
            )
            code = extract_python_code_block(reply)
            return {"reply": reply, "suggestedCode": code, "suggestedMode": "backtest"}

        reply = (
            f"**{sym} ({tf})** ke liye **EMA (9 / 21) Crossover Strategy** ready hai. "
            "Neeche **Load in Python Studio** click karein, **Range** (7D / 1M / 1Y) select karein aur **Run & Backtest** dabayein:\n\n"
            "```python\n"
            "# EMA 9 / 21 Crossover Strategy\n"
            "fast = ta.ema(close, 9)\n"
            "slow = ta.ema(close, 21)\n\n"
            "plot(fast, name=\"EMA 9\", color=\"#22D3EE\", width=2, overlay=True)\n"
            "plot(slow, name=\"EMA 21\", color=\"#F59E0B\", width=2, overlay=True)\n\n"
            "long_entry = ta.crossover(fast, slow)\n"
            "long_exit = ta.crossunder(fast, slow)\n"
            "short_entry = ta.crossunder(fast, slow)\n"
            "short_exit = ta.crossover(fast, slow)\n\n"
            "backtest(\n"
            "    long_entry=long_entry,\n"
            "    long_exit=long_exit,\n"
            "    short_entry=short_entry,\n"
            "    short_exit=short_exit,\n"
            "    stop_loss_pct=2.0,\n"
            "    take_profit_pct=4.5,\n"
            ")\n"
            "```"
        )
        code = extract_python_code_block(reply)
        return {"reply": reply, "suggestedCode": code, "suggestedMode": "backtest"}

    if any(k in q for k in ("supertrend", "vwap", "macd", "atr", "custom indicator", "indicator")):
        reply = (
            f"**{sym} ({tf})** ke liye **Supertrend + VWAP Signal Indicator** ready hai:\n\n"
            "```python\n"
            "# Custom Supertrend + VWAP Indicator\n"
            "st_line, st_dir = ta.supertrend(high, low, close, period=10, multiplier=3.0)\n"
            "vwap_line = ta.vwap(high, low, close, volume)\n\n"
            "plot(st_line, name=\"Supertrend (10,3)\", color=\"#089981\", width=2, overlay=True)\n"
            "plot(vwap_line, name=\"VWAP\", color=\"#38BDF8\", width=2, style=\"dashed\", overlay=True)\n\n"
            "signal(ta.crossover(close, st_line) & (close > vwap_line), label=\"Buy\", side=\"BUY\", color=\"#089981\")\n"
            "signal(ta.crossunder(close, st_line) & (close < vwap_line), label=\"Sell\", side=\"SELL\", color=\"#F23645\")\n"
            "```"
        )
        code = extract_python_code_block(reply)
        return {"reply": reply, "suggestedCode": code, "suggestedMode": "indicator"}

    # 2. Software Feature Training Guides
    if "footprint" in q or "intrabar" in q:
        return {
            "reply": (
                "### Footprint & Footprint (Intrabar) Kaise Use Karein\n"
                "1. Top Bar ke **Chart Type** menu se **Footprint** ya **Footprint (Intrabar)** select karein.\n"
                "2. Top-left pill par **⚙️ Settings** icon click karke **Volume**, **Delta**, ya **Bid × Ask** mode, **Imbalance Ratio (3.0x)**, **POC**, **Stacked Imbalances**, **nPOC**, **Absorption (`ABS`)**, aur **Bar Stats Matrix** customize karein.\n"
                "3. **ⓘ Info** icon par hover/click karke data provenance (Real Tick vs Estimated Intrabar) dekh sakte hain.\n"
                "4. Chart ko thoda zoom-in karein taaki numeric Bid/Ask cells clearly dikhein."
            ),
            "suggestedCode": None,
            "suggestedMode": "indicator",
        }

    if "heatmap" in q or "spoof" in q or "wall" in q:
        return {
            "reply": (
                "### L2 Liquidity Heatmap Kaise Use Karein\n"
                "1. Right Vertical Dock me **Layers** → **Liquidity Heatmap** ON karein (Crypto Binance/CoinDCX aur FYERS NSE stocks/F&O par supported).\n"
                "2. **Cyan/Green slabs** = resting Bid support walls, **Amber/Red slabs** = resting Ask resistance walls.\n"
                "3. Heatmap HUD settings (⚙️) me **Min Wall Age (30s/120s)** lagakar short-lived spoof walls hide kar sakte hain — persistent walls par `⏱` age aur `ABSORB / PULLED` tag dikhta hai."
            ),
            "suggestedCode": None,
            "suggestedMode": "indicator",
        }

    if "scanner" in q or "screener" in q or "option" in q or "payoff" in q:
        return {
            "reply": (
                "### Scanner & Options Terminal Guide\n"
                "- **Options Tab:** Top Bar me **Options** click karein (Deribit Crypto ya FYERS NSE Option Chain, Greeks, IV%, OI walls, aur 1-click contract charting).\n"
                "- **Scanner Tab:** 11 live tools milte hain:\n"
                "  1. **Orderflow Screener:** `Crypto (Binance)` ya `NSE F&O` select karke **Scan Live** dabayein — Stacked Imbalance, Absorption, CVD Divergence, L2 Wall, aur Pace Burst turant scan hota hai.\n"
                "  2. **Smart Strike Picker & Strategy Payoff:** Bullish/Bearish strikes rank karein aur Straddle/Condor/Spread payoff graph test karein.\n"
                "  3. **NSE Top Movers, OI/GEX Walls, FII/DII Flow, Sector Rotation, F&O Buildup, Delivery%, F&O Ban.**"
            ),
            "suggestedCode": None,
            "suggestedMode": "indicator",
        }

    if "replay" in q or "paper" in q or "broker" in q or "fyers" in q or "exness" in q:
        return {
            "reply": (
                "### Bar Replay, Paper Trading & Brokers Guide\n"
                "- **Bar Replay:** Top Bar me **Replay** click karein → chart par kisi historical candle par click karein → Play/Pause/Step buttons se live practice karein.\n"
                "- **Paper Trading:** Chart ke upar floating **Buy / Sell** buttons aur neeche **Paper Trading** drawer se Market/Limit/SL/TP simulated trades lagayein.\n"
                "- **Brokers:** Top-right **User Name** menu → **Broker Connections** me **FYERS (NSE)** aur **Exness (Forex)** setup karein (Binance/CoinDCX bina API key ke chalte hain)."
            ),
            "suggestedCode": None,
            "suggestedMode": "indicator",
        }

    # General Welcome / Guide + Offer API or Normal workflows
    return {
        "reply": (
            f"Namaste! Main **Insiderview AI Assistant** hoon (**Normal Mode — bina API key** chal raha hai; aap **API Setup** se apni Gemini API key bhi connect kar sakte hain).\n\n"
            f"Active Chart: **{sym} ({tf})**\n\n"
            "Mujhse aap pooch sakte hain:\n"
            "- **Software Training:** *'Footprint kaise use kare?'*, *'Heatmap spoof wall kaise padhe?'*, *'Scanner & Options kaise chalaye?'*\n"
            "- **Custom Python Indicator:** *'Delta bar histogram indicator banao'*, *'Supertrend VWAP indicator code do'*\n"
            "- **Strategy Backtester:** *'EMA crossover strategy code banao'*, *'RSI + VWAP backtest strategy do'*, *'Bollinger breakout strategy'*\n\n"
            "💡 Tip: Agar aapko live Google Gemini chahiye bina API ke, upar **Open Gemini Web** button se prompt auto-copy hokar `gemini.google.com` khul jayega."
        ),
        "suggestedCode": None,
        "suggestedMode": "indicator",
    }


async def chat_with_gemini_assistant(
    *,
    message: str,
    mode: str = "auto",
    api_key: str | None = None,
    model: str = DEFAULT_GEMINI_MODEL,
    history: list[dict[str, str]] | None = None,
    chart_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Execute an assistant turn via Gemini REST API or offline Normal mode."""
    clean_msg = str(message or "").strip()
    if not clean_msg:
        return {
            "ok": False,
            "modeUsed": "normal",
            "reply": "Please enter a question or strategy prompt.",
            "suggestedCode": None,
            "suggestedMode": "indicator",
            "error": "Empty message",
        }

    req_mode = str(mode or "auto").lower()
    has_key = bool(str(api_key or "").strip())
    use_api = req_mode == "api" or (req_mode == "auto" and has_key)

    if not use_api:
        normal = build_normal_mode_reply(clean_msg, chart_context)
        return {
            "ok": True,
            "modeUsed": "normal",
            "reply": normal["reply"],
            "suggestedCode": normal.get("suggestedCode"),
            "suggestedMode": normal.get("suggestedMode", "indicator"),
        }

    if not has_key:
        return {
            "ok": False,
            "modeUsed": "api",
            "reply": "Gemini API Key set nahi hai. API Setup me key daalein ya **Normal (No API Key)** mode use karein.",
            "suggestedCode": None,
            "suggestedMode": "indicator",
            "error": "Missing Gemini API Key",
        }

    safe_model = model if model in SUPPORTED_GEMINI_MODELS else DEFAULT_GEMINI_MODEL
    endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{safe_model}:generateContent"

    contents: list[dict[str, Any]] = []
    for item in (history or [])[-10:]:
        role = "model" if str(item.get("role", "")).lower() in ("assistant", "model") else "user"
        text = str(item.get("text") or "").strip()
        if text:
            contents.append({"role": role, "parts": [{"text": text}]})
    contents.append({"role": "user", "parts": [{"text": clean_msg}]})

    body: dict[str, Any] = {
        "systemInstruction": {
            "parts": [{"text": _build_system_instruction(chart_context)}],
        },
        "contents": contents,
        "generationConfig": {
            "temperature": 0.35,
            "maxOutputTokens": 2048,
        },
    }

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(
                endpoint,
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": str(api_key).strip(),
                },
                json=body,
            )
        if resp.status_code != 200:
            err_detail = f"Gemini API HTTP {resp.status_code}"
            try:
                err_json = resp.json()
                msg = err_json.get("error", {}).get("message")
                if msg:
                    err_detail = f"{err_detail}: {msg}"
            except Exception:
                pass
            return {
                "ok": False,
                "modeUsed": "api",
                "reply": f"Gemini API request failed ({err_detail}). Aap **Normal** mode par switch karke turant continue kar sakte hain.",
                "suggestedCode": None,
                "suggestedMode": "indicator",
                "error": err_detail,
            }

        data = resp.json()
        candidates = data.get("candidates") or []
        parts = (candidates[0].get("content", {}).get("parts") or []) if candidates else []
        reply_text = "\n".join(str(p.get("text") or "") for p in parts if isinstance(p, dict)).strip()
        if not reply_text:
            reply_text = "Gemini returned an empty response. Please rephrase your question."
        code = extract_python_code_block(reply_text)
        return {
            "ok": True,
            "modeUsed": "api",
            "reply": reply_text,
            "suggestedCode": code,
            "suggestedMode": infer_script_mode(code),
        }
    except Exception as exc:
        return {
            "ok": False,
            "modeUsed": "api",
            "reply": f"Network error reaching Gemini API ({exc}). Normal mode bina internet/API ke bhi kaam karta hai.",
            "suggestedCode": None,
            "suggestedMode": "indicator",
            "error": str(exc),
        }
