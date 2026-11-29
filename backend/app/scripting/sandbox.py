"""AST-validated Python sandbox for Custom Technical Indicators & Strategy Backtesting."""

from __future__ import annotations

import ast
import math
import time
from typing import Any

import numpy as np


class PythonScriptExecutionError(ValueError):
    """Raised when a user script fails AST validation or runtime execution."""


_MAX_SCRIPT_BYTES = 32_768
_MAX_CANDLES = 25_000
_MAX_PRINT_LINES = 60

_FORBIDDEN_CALLS: frozenset[str] = frozenset(
    {
        "__import__",
        "eval",
        "exec",
        "compile",
        "open",
        "input",
        "breakpoint",
        "getattr",
        "setattr",
        "delattr",
        "globals",
        "locals",
        "vars",
        "dir",
        "memoryview",
        "object",
        "type",
    }
)

_FORBIDDEN_ATTR_PREFIX = "__"


def _validate_script_ast(code: str) -> ast.Module:
    if not isinstance(code, str) or not code.strip():
        raise PythonScriptExecutionError("Python script code cannot be empty.")
    if len(code.encode("utf-8")) > _MAX_SCRIPT_BYTES:
        raise PythonScriptExecutionError(
            f"Script exceeds maximum size limit ({_MAX_SCRIPT_BYTES} bytes)."
        )
    try:
        tree = ast.parse(code, mode="exec")
    except SyntaxError as exc:
        raise PythonScriptExecutionError(
            f"SyntaxError at line {exc.lineno}: {exc.msg}"
        ) from exc

    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            raise PythonScriptExecutionError(
                "Imports are disabled inside the sandbox. Built-in `np`, `math`, and `ta` are already available."
            )
        if isinstance(node, ast.Attribute) and node.attr.startswith(_FORBIDDEN_ATTR_PREFIX):
            raise PythonScriptExecutionError(
                f"Access to dunder attribute '{node.attr}' is not allowed in the sandbox."
            )
        if isinstance(node, ast.Name) and node.id.startswith(_FORBIDDEN_ATTR_PREFIX):
            raise PythonScriptExecutionError(
                f"Identifier '{node.id}' is not allowed in the sandbox."
            )
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in _FORBIDDEN_CALLS:
                raise PythonScriptExecutionError(
                    f"Call to '{node.func.id}()' is blocked inside the sandbox."
                )
    return tree


def _to_float_array(values: Any) -> np.ndarray:
    arr = np.asarray(values, dtype=np.float64)
    if arr.ndim != 1:
        raise PythonScriptExecutionError("Series inputs must be 1-dimensional arrays.")
    return arr


def _to_bool_array(values: Any, length: int) -> np.ndarray:
    if values is None:
        return np.zeros(length, dtype=bool)
    arr = np.asarray(values)
    if arr.ndim != 1 or len(arr) != length:
        raise PythonScriptExecutionError(
            f"Signal array length ({len(arr) if arr.ndim == 1 else 'ND'}) must match candle count ({length})."
        )
    if arr.dtype == bool:
        return arr.copy()
    return np.nan_to_num(arr.astype(np.float64), nan=0.0) > 0.0


class TaLibrary:
    """Vectorized NumPy technical analysis helpers exposed as `ta` inside scripts."""

    @staticmethod
    def sma(series: Any, period: int = 14) -> np.ndarray:
        arr = _to_float_array(series)
        n = len(arr)
        p = max(1, int(period))
        out = np.full(n, np.nan, dtype=np.float64)
        if n < p:
            return out
        csum = np.cumsum(np.where(np.isnan(arr), 0.0, arr))
        valid = np.cumsum(~np.isnan(arr))
        for i in range(p - 1, n):
            prev_s = csum[i - p] if i >= p else 0.0
            prev_v = valid[i - p] if i >= p else 0
            if (valid[i] - prev_v) == p:
                out[i] = (csum[i] - prev_s) / p
        return out

    @staticmethod
    def ema(series: Any, period: int = 14) -> np.ndarray:
        arr = _to_float_array(series)
        n = len(arr)
        p = max(1, int(period))
        out = np.full(n, np.nan, dtype=np.float64)
        if n == 0:
            return out
        alpha = 2.0 / (p + 1.0)
        ema_val = np.nan
        for i in range(n):
            v = arr[i]
            if math.isnan(v):
                continue
            if math.isnan(ema_val):
                if i >= p - 1 and not np.isnan(arr[i - p + 1 : i + 1]).any():
                    ema_val = float(np.mean(arr[i - p + 1 : i + 1]))
                else:
                    ema_val = float(v)
            else:
                ema_val = alpha * float(v) + (1.0 - alpha) * ema_val
            out[i] = ema_val
        return out

    @staticmethod
    def wma(series: Any, period: int = 14) -> np.ndarray:
        arr = _to_float_array(series)
        n = len(arr)
        p = max(1, int(period))
        out = np.full(n, np.nan, dtype=np.float64)
        if n < p:
            return out
        weights = np.arange(1, p + 1, dtype=np.float64)
        w_sum = float(weights.sum())
        for i in range(p - 1, n):
            window = arr[i - p + 1 : i + 1]
            if not np.isnan(window).any():
                out[i] = float(np.dot(window, weights) / w_sum)
        return out

    @staticmethod
    def rma(series: Any, period: int = 14) -> np.ndarray:
        arr = _to_float_array(series)
        n = len(arr)
        p = max(1, int(period))
        out = np.full(n, np.nan, dtype=np.float64)
        if n < p:
            return out
        alpha = 1.0 / p
        val = np.nan
        for i in range(n):
            v = arr[i]
            if math.isnan(v):
                continue
            if math.isnan(val):
                if i >= p - 1 and not np.isnan(arr[i - p + 1 : i + 1]).any():
                    val = float(np.mean(arr[i - p + 1 : i + 1]))
                    out[i] = val
            else:
                val = alpha * float(v) + (1.0 - alpha) * val
                out[i] = val
        return out

    @classmethod
    def rsi(cls, series: Any, period: int = 14) -> np.ndarray:
        arr = _to_float_array(series)
        n = len(arr)
        p = max(1, int(period))
        out = np.full(n, np.nan, dtype=np.float64)
        if n <= p:
            return out
        diff = np.diff(arr, prepend=np.nan)
        gains = np.where(diff > 0, diff, 0.0)
        losses = np.where(diff < 0, -diff, 0.0)
        gains[0] = np.nan
        losses[0] = np.nan
        avg_gain = cls.rma(gains, p)
        avg_loss = cls.rma(losses, p)
        for i in range(n):
            ag = avg_gain[i]
            al = avg_loss[i]
            if math.isnan(ag) or math.isnan(al):
                continue
            if al == 0.0:
                out[i] = 100.0 if ag > 0 else 50.0
            else:
                rs = ag / al
                out[i] = 100.0 - (100.0 / (1.0 + rs))
        return out

    @classmethod
    def macd(
        cls, series: Any, fast: int = 12, slow: int = 26, signal: int = 9
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        arr = _to_float_array(series)
        fast_ema = cls.ema(arr, max(1, int(fast)))
        slow_ema = cls.ema(arr, max(1, int(slow)))
        macd_line = fast_ema - slow_ema
        sig_line = cls.ema(macd_line, max(1, int(signal)))
        hist = macd_line - sig_line
        return macd_line, sig_line, hist

    @classmethod
    def bb(
        cls, series: Any, period: int = 20, mult: float = 2.0
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        arr = _to_float_array(series)
        basis = cls.sma(arr, period)
        std = cls.stdev(arr, period)
        upper = basis + mult * std
        lower = basis - mult * std
        return upper, basis, lower

    @staticmethod
    def stdev(series: Any, period: int = 20) -> np.ndarray:
        arr = _to_float_array(series)
        n = len(arr)
        p = max(1, int(period))
        out = np.full(n, np.nan, dtype=np.float64)
        for i in range(p - 1, n):
            win = arr[i - p + 1 : i + 1]
            if not np.isnan(win).any():
                out[i] = float(np.std(win, ddof=0))
        return out

    @classmethod
    def atr(cls, high: Any, low: Any, close: Any, period: int = 14) -> np.ndarray:
        h = _to_float_array(high)
        l = _to_float_array(low)
        c = _to_float_array(close)
        n = len(c)
        out = np.full(n, np.nan, dtype=np.float64)
        if n == 0:
            return out
        tr = np.empty(n, dtype=np.float64)
        tr[0] = h[0] - l[0]
        for i in range(1, n):
            tr[i] = max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
        return cls.rma(tr, max(1, int(period)))

    @staticmethod
    def vwap(high: Any, low: Any, close: Any, volume: Any) -> np.ndarray:
        h = _to_float_array(high)
        l = _to_float_array(low)
        c = _to_float_array(close)
        v = np.maximum(0.0, _to_float_array(volume))
        tp = (h + l + c) / 3.0
        cum_pv = np.cumsum(tp * v)
        cum_v = np.cumsum(v)
        return np.where(cum_v > 0, cum_pv / np.where(cum_v > 0, cum_v, 1.0), tp)

    @classmethod
    def supertrend(
        cls,
        high: Any,
        low: Any,
        close: Any,
        period: int = 10,
        multiplier: float = 3.0,
    ) -> tuple[np.ndarray, np.ndarray]:
        h = _to_float_array(high)
        l = _to_float_array(low)
        c = _to_float_array(close)
        n = len(c)
        atr_vals = cls.atr(h, l, c, period)
        st = np.full(n, np.nan, dtype=np.float64)
        direction = np.ones(n, dtype=np.float64)
        if n == 0:
            return st, direction
        hl2 = (h + l) * 0.5
        final_upper = np.full(n, np.nan, dtype=np.float64)
        final_lower = np.full(n, np.nan, dtype=np.float64)
        for i in range(n):
            a = atr_vals[i]
            if math.isnan(a):
                continue
            basic_up = hl2[i] + multiplier * a
            basic_dn = hl2[i] - multiplier * a
            if i == 0 or math.isnan(final_upper[i - 1]):
                final_upper[i] = basic_up
                final_lower[i] = basic_dn
                direction[i] = 1.0
                st[i] = final_lower[i]
                continue
            final_upper[i] = (
                basic_up
                if basic_up < final_upper[i - 1] or c[i - 1] > final_upper[i - 1]
                else final_upper[i - 1]
            )
            final_lower[i] = (
                basic_dn
                if basic_dn > final_lower[i - 1] or c[i - 1] < final_lower[i - 1]
                else final_lower[i - 1]
            )
            prev_dir = direction[i - 1]
            if prev_dir < 0 and c[i] > final_upper[i]:
                direction[i] = 1.0
            elif prev_dir > 0 and c[i] < final_lower[i]:
                direction[i] = -1.0
            else:
                direction[i] = prev_dir
            st[i] = final_lower[i] if direction[i] > 0 else final_upper[i]
        return st, direction

    @staticmethod
    def highest(series: Any, period: int = 14) -> np.ndarray:
        arr = _to_float_array(series)
        n = len(arr)
        p = max(1, int(period))
        out = np.full(n, np.nan, dtype=np.float64)
        for i in range(p - 1, n):
            out[i] = float(np.nanmax(arr[i - p + 1 : i + 1]))
        return out

    @staticmethod
    def lowest(series: Any, period: int = 14) -> np.ndarray:
        arr = _to_float_array(series)
        n = len(arr)
        p = max(1, int(period))
        out = np.full(n, np.nan, dtype=np.float64)
        for i in range(p - 1, n):
            out[i] = float(np.nanmin(arr[i - p + 1 : i + 1]))
        return out

    @staticmethod
    def shift(series: Any, periods: int = 1) -> np.ndarray:
        arr = _to_float_array(series)
        n = len(arr)
        k = int(periods)
        out = np.full(n, np.nan, dtype=np.float64)
        if k == 0:
            return arr.copy()
        if k > 0 and k < n:
            out[k:] = arr[: n - k]
        elif k < 0 and -k < n:
            out[: n + k] = arr[-k:]
        return out

    @staticmethod
    def crossover(a: Any, b: Any) -> np.ndarray:
        aa = _to_float_array(a)
        bb = np.broadcast_to(_to_float_array(b) if not np.isscalar(b) else np.full_like(aa, float(b)), aa.shape)
        n = len(aa)
        out = np.zeros(n, dtype=bool)
        for i in range(1, n):
            if (
                not math.isnan(aa[i - 1])
                and not math.isnan(bb[i - 1])
                and not math.isnan(aa[i])
                and not math.isnan(bb[i])
            ):
                out[i] = aa[i - 1] <= bb[i - 1] and aa[i] > bb[i]
        return out

    @staticmethod
    def crossunder(a: Any, b: Any) -> np.ndarray:
        aa = _to_float_array(a)
        bb = np.broadcast_to(_to_float_array(b) if not np.isscalar(b) else np.full_like(aa, float(b)), aa.shape)
        n = len(aa)
        out = np.zeros(n, dtype=bool)
        for i in range(1, n):
            if (
                not math.isnan(aa[i - 1])
                and not math.isnan(bb[i - 1])
                and not math.isnan(aa[i])
                and not math.isnan(bb[i])
            ):
                out[i] = aa[i - 1] >= bb[i - 1] and aa[i] < bb[i]
        return out

    @staticmethod
    def pct_change(series: Any, periods: int = 1) -> np.ndarray:
        arr = _to_float_array(series)
        prev = TaLibrary.shift(arr, periods)
        return np.where((prev != 0.0) & (~np.isnan(prev)), ((arr - prev) / prev) * 100.0, np.nan)

    @staticmethod
    def delta(open_arr: Any, high: Any, low: Any, close: Any, volume: Any) -> np.ndarray:
        op = _to_float_array(open_arr)
        hi = _to_float_array(high)
        lo = _to_float_array(low)
        cl = _to_float_array(close)
        vol = np.maximum(0.0, _to_float_array(volume))
        rng = hi - lo
        safe_rng = np.where(rng > 1e-12, rng, 1.0)
        raw_factor = np.where(
            rng > 1e-12,
            ((cl - op) / safe_rng) * 0.8 + ((2.0 * cl - hi - lo) / safe_rng) * 0.2,
            np.where(cl >= op, 0.4, -0.4),
        )
        factor = np.clip(raw_factor, -1.0, 1.0)
        return vol * factor

    @classmethod
    def cvd(cls, open_arr: Any, high: Any, low: Any, close: Any, volume: Any) -> np.ndarray:
        return np.cumsum(cls.delta(open_arr, high, low, close, volume))

    @classmethod
    def zscore(cls, series: Any, period: int = 20) -> np.ndarray:
        arr = _to_float_array(series)
        mean = cls.sma(arr, period)
        std = cls.stdev(arr, period)
        return np.where((std > 0) & (~np.isnan(std)), (arr - mean) / std, np.nan)


BUILTIN_PYTHON_SCRIPTS: list[dict[str, Any]] = [
    {
        "id": "tpl_ema_cross_strategy",
        "name": "EMA 9 / 21 Crossover Strategy",
        "mode": "backtest",
        "overlay": True,
        "builtin": True,
        "description": "Trend-following strategy plotting Fast EMA(9) & Slow EMA(21) with Long/Short crossover backtest.",
        "code": """# EMA 9 / 21 Crossover Strategy + Overlay Plots
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)

plot(fast, name="EMA 9", color="#22D3EE", width=2, overlay=True)
plot(slow, name="EMA 21", color="#F59E0B", width=2, overlay=True)

long_entry = ta.crossover(fast, slow)
long_exit = ta.crossunder(fast, slow)
short_entry = ta.crossunder(fast, slow)
short_exit = ta.crossover(fast, slow)

backtest(
    long_entry=long_entry,
    long_exit=long_exit,
    short_entry=short_entry,
    short_exit=short_exit,
    stop_loss_pct=2.0,
    take_profit_pct=4.5,
)
print("EMA Crossover bars evaluated:", len(close))
""",
    },
    {
        "id": "tpl_rsi_mean_reversion",
        "name": "RSI (14) Mean Reversion",
        "mode": "backtest",
        "overlay": False,
        "builtin": True,
        "description": "Oscillator indicator plotting RSI(14) in bottom pane & trading 30/70 mean reversion.",
        "code": """# RSI (14) Mean Reversion Indicator & Backtest
rsi_val = ta.rsi(close, 14)

plot(rsi_val, name="RSI 14", color="#A855F7", width=2, overlay=False)
plot(np.full_like(close, 70.0), name="Overbought 70", color="#F23645", width=1, style="dashed", overlay=False)
plot(np.full_like(close, 30.0), name="Oversold 30", color="#089981", width=1, style="dashed", overlay=False)

long_entry = ta.crossover(rsi_val, 30.0)
long_exit = ta.crossover(rsi_val, 65.0)
short_entry = ta.crossunder(rsi_val, 70.0)
short_exit = ta.crossunder(rsi_val, 35.0)

backtest(
    long_entry=long_entry,
    long_exit=long_exit,
    short_entry=short_entry,
    short_exit=short_exit,
    stop_loss_pct=2.5,
)
print("Latest RSI:", round(float(rsi_val[-1]), 2) if len(rsi_val) else None)
""",
    },
    {
        "id": "tpl_supertrend_vwap",
        "name": "Supertrend + VWAP Custom Indicator",
        "mode": "indicator",
        "overlay": True,
        "builtin": True,
        "description": "Pure custom Python overlay plotting Supertrend(10, 3.0), Cumulative VWAP, and bullish signals.",
        "code": """# Custom Overlay Indicator: Supertrend + VWAP
st_line, st_dir = ta.supertrend(high, low, close, period=10, multiplier=3.0)
vwap_line = ta.vwap(high, low, close, volume)

plot(st_line, name="Supertrend (10,3)", color="#089981", width=2, overlay=True)
plot(vwap_line, name="VWAP", color="#38BDF8", width=2, style="dashed", overlay=True)

bull_flip = ta.crossover(close, st_line) & (close > vwap_line)
bear_flip = ta.crossunder(close, st_line) & (close < vwap_line)
signal(bull_flip, label="ST Buy", side="BUY", color="#089981")
signal(bear_flip, label="ST Sell", side="SELL", color="#F23645")
print("Overlay indicator ready on", symbol, timeframe)
""",
    },
    {
        "id": "tpl_bb_breakout_strategy",
        "name": "Bollinger Band Breakout Strategy",
        "mode": "backtest",
        "overlay": True,
        "builtin": True,
        "description": "Plots Bollinger Bands(20, 2.0) and enters trend breakouts above/below outer bands.",
        "code": """# Bollinger Band Breakout Strategy
upper, basis, lower = ta.bb(close, period=20, mult=2.0)

plot(upper, name="BB Upper", color="#3B82F6", width=1, overlay=True)
plot(basis, name="BB Basis", color="#94A3B8", width=1, style="dashed", overlay=True)
plot(lower, name="BB Lower", color="#3B82F6", width=1, overlay=True)

long_entry = ta.crossover(close, upper)
long_exit = ta.crossunder(close, basis)
short_entry = ta.crossunder(close, lower)
short_exit = ta.crossover(close, basis)

backtest(
    long_entry=long_entry,
    long_exit=long_exit,
    short_entry=short_entry,
    short_exit=short_exit,
    stop_loss_pct=3.0,
    take_profit_pct=6.0,
)
""",
    },
    {
        "id": "tpl_delta_histogram",
        "name": "Delta Bars (Histogram)",
        "mode": "indicator",
        "overlay": False,
        "builtin": True,
        "description": "Plots per-bar Orderflow Delta as green/red histogram bars in a lower pane with a 14-bar EMA.",
        "code": """# Delta Bars Indicator (Green/Red Histogram + EMA Signal Line)
bar_delta = delta
delta_ema = ta.ema(bar_delta, 14)

plot(
    bar_delta,
    name="Delta Bars",
    plot_type="bar",
    up_color="#089981",
    down_color="#F23645",
    overlay=False,
)
plot(delta_ema, name="Delta EMA 14", color="#FACC15", width=2, overlay=False)

print("Latest Bar Delta:", round(float(bar_delta[-1]), 2) if len(bar_delta) else 0.0)
""",
    },
]


def _run_vectorized_backtest(
    *,
    time_sec: list[int],
    open_arr: np.ndarray,
    high_arr: np.ndarray,
    low_arr: np.ndarray,
    close_arr: np.ndarray,
    long_entry: np.ndarray,
    long_exit: np.ndarray,
    short_entry: np.ndarray,
    short_exit: np.ndarray,
    initial_capital: float,
    fee_bps: float,
    slippage_bps: float,
    stop_loss_pct: float | None,
    take_profit_pct: float | None,
    qty_pct: float,
) -> dict[str, Any]:
    n = len(close_arr)
    equity = float(initial_capital)
    fee_rate = max(0.0, float(fee_bps)) / 10_000.0
    slip_rate = max(0.0, float(slippage_bps)) / 10_000.0
    alloc_frac = max(0.05, min(1.0, float(qty_pct) / 100.0))

    pos_side: str | None = None
    entry_price = 0.0
    entry_qty = 0.0
    entry_time = 0
    entry_bar = 0
    entry_fee = 0.0

    trades: list[dict[str, Any]] = []
    markers: list[dict[str, Any]] = []
    equity_curve: list[dict[str, Any]] = []

    peak_equity = equity
    max_drawdown = 0.0
    max_drawdown_pct = 0.0
    bar_returns: list[float] = []
    prev_mtm = equity

    def _close_position(idx: int, raw_exit_price: float, reason: str) -> None:
        nonlocal equity, pos_side, entry_price, entry_qty, entry_time, entry_bar, entry_fee
        if pos_side is None:
            return
        if pos_side == "LONG":
            fill_exit = raw_exit_price * (1.0 - slip_rate)
            gross_pnl = (fill_exit - entry_price) * entry_qty
            marker_side = "SELL"
        else:
            fill_exit = raw_exit_price * (1.0 + slip_rate)
            gross_pnl = (entry_price - fill_exit) * entry_qty
            marker_side = "BUY"
        exit_fee = abs(fill_exit * entry_qty) * fee_rate
        net_pnl = gross_pnl - entry_fee - exit_fee
        equity += net_pnl
        notional = max(1e-9, entry_price * entry_qty)
        pnl_pct = (net_pnl / notional) * 100.0
        trades.append(
            {
                "id": len(trades) + 1,
                "side": pos_side,
                "entryTimeSec": int(entry_time),
                "exitTimeSec": int(time_sec[idx]),
                "entryPrice": round(entry_price, 6),
                "exitPrice": round(fill_exit, 6),
                "qty": round(entry_qty, 6),
                "pnl": round(net_pnl, 2),
                "pnlPct": round(pnl_pct, 2),
                "exitReason": reason,
                "barsHeld": max(1, idx - entry_bar),
            }
        )
        markers.append(
            {
                "timeSec": int(time_sec[idx]),
                "side": marker_side,
                "price": round(fill_exit, 6),
                "label": f"Exit {pos_side} ({reason})",
            }
        )
        pos_side = None
        entry_price = 0.0
        entry_qty = 0.0
        entry_fee = 0.0

    for i in range(n):
        c_px = float(close_arr[i])
        h_px = float(high_arr[i])
        l_px = float(low_arr[i])
        if not math.isfinite(c_px) or c_px <= 0:
            continue

        # 1. Check stop-loss / take-profit / explicit exit on active position
        if pos_side == "LONG":
            sl_hit = (
                stop_loss_pct is not None
                and stop_loss_pct > 0
                and l_px <= entry_price * (1.0 - stop_loss_pct / 100.0)
            )
            tp_hit = (
                take_profit_pct is not None
                and take_profit_pct > 0
                and h_px >= entry_price * (1.0 + take_profit_pct / 100.0)
            )
            if sl_hit:
                _close_position(i, entry_price * (1.0 - stop_loss_pct / 100.0), "SL")
            elif tp_hit:
                _close_position(i, entry_price * (1.0 + take_profit_pct / 100.0), "TP")
            elif long_exit[i] or short_entry[i]:
                _close_position(i, c_px, "Signal")
        elif pos_side == "SHORT":
            sl_hit = (
                stop_loss_pct is not None
                and stop_loss_pct > 0
                and h_px >= entry_price * (1.0 + stop_loss_pct / 100.0)
            )
            tp_hit = (
                take_profit_pct is not None
                and take_profit_pct > 0
                and l_px <= entry_price * (1.0 - take_profit_pct / 100.0)
            )
            if sl_hit:
                _close_position(i, entry_price * (1.0 + stop_loss_pct / 100.0), "SL")
            elif tp_hit:
                _close_position(i, entry_price * (1.0 - take_profit_pct / 100.0), "TP")
            elif short_exit[i] or long_entry[i]:
                _close_position(i, c_px, "Signal")

        # 2. Enter new position if flat and equity positive
        if pos_side is None and equity > 0:
            if long_entry[i] and not short_entry[i]:
                fill_entry = c_px * (1.0 + slip_rate)
                alloc = equity * alloc_frac
                qty = alloc / max(1e-9, fill_entry)
                pos_side = "LONG"
                entry_price = fill_entry
                entry_qty = qty
                entry_time = time_sec[i]
                entry_bar = i
                entry_fee = abs(fill_entry * qty) * fee_rate
                markers.append(
                    {
                        "timeSec": int(time_sec[i]),
                        "side": "BUY",
                        "price": round(fill_entry, 6),
                        "label": "Long",
                    }
                )
            elif short_entry[i] and not long_entry[i]:
                fill_entry = c_px * (1.0 - slip_rate)
                alloc = equity * alloc_frac
                qty = alloc / max(1e-9, fill_entry)
                pos_side = "SHORT"
                entry_price = fill_entry
                entry_qty = qty
                entry_time = time_sec[i]
                entry_bar = i
                entry_fee = abs(fill_entry * qty) * fee_rate
                markers.append(
                    {
                        "timeSec": int(time_sec[i]),
                        "side": "SELL",
                        "price": round(fill_entry, 6),
                        "label": "Short",
                    }
                )

        # 3. Mark-to-market equity & drawdown tracking
        unrealized = 0.0
        if pos_side == "LONG":
            unrealized = (c_px - entry_price) * entry_qty - entry_fee
        elif pos_side == "SHORT":
            unrealized = (entry_price - c_px) * entry_qty - entry_fee
        mtm_equity = equity + unrealized
        if mtm_equity > peak_equity:
            peak_equity = mtm_equity
        dd = max(0.0, peak_equity - mtm_equity)
        dd_pct = (dd / peak_equity) * 100.0 if peak_equity > 0 else 0.0
        if dd > max_drawdown:
            max_drawdown = dd
        if dd_pct > max_drawdown_pct:
            max_drawdown_pct = dd_pct
        if prev_mtm > 0:
            bar_returns.append((mtm_equity - prev_mtm) / prev_mtm)
        prev_mtm = mtm_equity

        equity_curve.append(
            {
                "timeSec": int(time_sec[i]),
                "equity": round(mtm_equity, 2),
                "drawdownPct": round(dd_pct, 2),
            }
        )

    # Close any open position at final bar close for complete summary
    if pos_side is not None and n > 0:
        _close_position(n - 1, float(close_arr[-1]), "EndOfData")
        if equity_curve:
            equity_curve[-1]["equity"] = round(equity, 2)

    wins = [t for t in trades if t["pnl"] > 0]
    losses = [t for t in trades if t["pnl"] <= 0]
    gross_profit = sum(t["pnl"] for t in wins)
    gross_loss = abs(sum(t["pnl"] for t in losses))
    net_profit = equity - initial_capital
    net_profit_pct = (net_profit / initial_capital) * 100.0 if initial_capital > 0 else 0.0
    total_trades = len(trades)
    win_rate_pct = (len(wins) / total_trades) * 100.0 if total_trades > 0 else 0.0
    profit_factor = (
        round(gross_profit / gross_loss, 2)
        if gross_loss > 1e-9
        else (99.99 if gross_profit > 0 else 0.0)
    )
    avg_win = gross_profit / len(wins) if wins else 0.0
    avg_loss = -(gross_loss / len(losses)) if losses else 0.0
    expectancy = net_profit / total_trades if total_trades > 0 else 0.0
    avg_hold_bars = (
        sum(t["barsHeld"] for t in trades) / total_trades if total_trades > 0 else 0.0
    )

    sharpe = 0.0
    if len(bar_returns) >= 2:
        ret_arr = np.asarray(bar_returns, dtype=np.float64)
        std_r = float(np.std(ret_arr, ddof=1))
        if std_r > 1e-12:
            sharpe = float((np.mean(ret_arr) / std_r) * math.sqrt(min(len(bar_returns), 252)))

    return {
        "metrics": {
            "initialCapital": round(initial_capital, 2),
            "finalEquity": round(equity, 2),
            "netProfit": round(net_profit, 2),
            "netProfitPct": round(net_profit_pct, 2),
            "totalTrades": total_trades,
            "winningTrades": len(wins),
            "losingTrades": len(losses),
            "winRatePct": round(win_rate_pct, 2),
            "profitFactor": profit_factor,
            "expectancy": round(expectancy, 2),
            "grossProfit": round(gross_profit, 2),
            "grossLoss": round(gross_loss, 2),
            "maxDrawdown": round(max_drawdown, 2),
            "maxDrawdownPct": round(max_drawdown_pct, 2),
            "sharpeRatio": round(sharpe, 2),
            "avgWin": round(avg_win, 2),
            "avgLoss": round(avg_loss, 2),
            "avgHoldBars": round(avg_hold_bars, 1),
        },
        "trades": trades,
        "equityCurve": equity_curve,
        "markers": markers,
    }


def execute_python_script(
    *,
    code: str,
    candles: list[dict[str, Any]],
    symbol: str = "BTCUSDT",
    timeframe: str = "1h",
    mode: str = "indicator",
    initial_capital: float = 100_000.0,
    fee_bps: float = 4.0,
    slippage_bps: float = 2.0,
) -> dict[str, Any]:
    """Compile, validate, and execute a user Python indicator/strategy script."""
    t_start = time.perf_counter()
    tree = _validate_script_ast(code)
    if not candles:
        raise PythonScriptExecutionError("No candle data available to evaluate script.")
    sliced = candles[-_MAX_CANDLES:]

    n = len(sliced)
    time_ms_list: list[int] = []
    time_sec_list: list[int] = []
    open_arr = np.empty(n, dtype=np.float64)
    high_arr = np.empty(n, dtype=np.float64)
    low_arr = np.empty(n, dtype=np.float64)
    close_arr = np.empty(n, dtype=np.float64)
    vol_arr = np.empty(n, dtype=np.float64)
    delta_arr = np.full(n, np.nan, dtype=np.float64)

    for idx, c in enumerate(sliced):
        raw_t = c.get("openTimeMs", c.get("open_time_ms", c.get("time", 0)))
        t_val = int(raw_t or 0)
        t_sec = t_val // 1000 if t_val > 10_000_000_000 else t_val
        time_ms_list.append(t_sec * 1000)
        time_sec_list.append(t_sec)
        open_arr[idx] = float(c.get("open") or 0.0)
        high_arr[idx] = float(c.get("high") or 0.0)
        low_arr[idx] = float(c.get("low") or 0.0)
        close_arr[idx] = float(c.get("close") or 0.0)
        vol_arr[idx] = float(c.get("volume") or 0.0)
        if c.get("delta") is not None:
            delta_arr[idx] = float(c.get("delta") or 0.0)

    est_delta = TaLibrary.delta(open_arr, high_arr, low_arr, close_arr, vol_arr)
    delta_arr = np.where(np.isnan(delta_arr), est_delta, delta_arr)

    plots: list[dict[str, Any]] = []
    markers: list[dict[str, Any]] = []
    logs: list[str] = []
    backtest_result: dict[str, Any] | None = None

    def _safe_print(*args: Any) -> None:
        if len(logs) < _MAX_PRINT_LINES:
            logs.append(" ".join(str(a) for a in args))

    def _plot(
        values: Any,
        name: str = "Plot",
        color: str = "#2962FF",
        width: int = 2,
        style: str = "solid",
        overlay: bool = True,
        plot_type: str = "line",
        up_color: str = "#089981",
        down_color: str = "#F23645",
    ) -> None:
        arr = _to_float_array(values)
        if len(arr) != n:
            raise PythonScriptExecutionError(
                f"plot('{name}') length {len(arr)} does not match candle count {n}."
            )
        norm_type = str(plot_type or "line").lower()
        norm_style = str(style or "solid").lower()
        is_hist = norm_type in ("bar", "histogram", "hist") or norm_style in ("bar", "histogram", "hist")
        points: list[dict[str, Any]] = []
        for i in range(n):
            v = float(arr[i])
            if math.isfinite(v):
                pt: dict[str, Any] = {"time": time_sec_list[i], "value": round(v, 6)}
                if is_hist:
                    pt["color"] = str(up_color or "#089981") if v >= 0 else str(down_color or "#F23645")
                points.append(pt)
        plots.append(
            {
                "key": f"plot_{len(plots) + 1}",
                "name": str(name or f"Plot {len(plots) + 1}")[:48],
                "color": str(color or "#2962FF"),
                "lineWidth": 1 if int(width) <= 1 else 2,
                "dashed": norm_style in ("dashed", "dotted"),
                "overlay": bool(overlay),
                "plotType": "histogram" if is_hist else "line",
                "upColor": str(up_color or "#089981"),
                "downColor": str(down_color or "#F23645"),
                "data": points,
            }
        )

    def _signal(
        condition: Any,
        label: str = "Signal",
        side: str = "BUY",
        color: str | None = None,
    ) -> None:
        mask = _to_bool_array(condition, n)
        norm_side = "SELL" if str(side).upper() == "SELL" else "BUY"
        for i in range(n):
            if mask[i]:
                markers.append(
                    {
                        "timeSec": time_sec_list[i],
                        "side": norm_side,
                        "price": round(float(close_arr[i]), 6),
                        "label": str(label or norm_side)[:32],
                        **({"color": str(color)} if color else {}),
                    }
                )

    def _backtest(
        long_entry: Any = None,
        long_exit: Any = None,
        short_entry: Any = None,
        short_exit: Any = None,
        stop_loss_pct: float | None = None,
        take_profit_pct: float | None = None,
        qty_pct: float = 100.0,
        capital: float | None = None,
        fee_bps_override: float | None = None,
        slippage_bps_override: float | None = None,
    ) -> dict[str, Any]:
        nonlocal backtest_result
        eff_cap = float(capital) if capital is not None and capital > 0 else float(initial_capital)
        eff_fee = float(fee_bps_override) if fee_bps_override is not None else float(fee_bps)
        eff_slip = float(slippage_bps_override) if slippage_bps_override is not None else float(slippage_bps)
        backtest_result = _run_vectorized_backtest(
            time_sec=time_sec_list,
            open_arr=open_arr,
            high_arr=high_arr,
            low_arr=low_arr,
            close_arr=close_arr,
            long_entry=_to_bool_array(long_entry, n),
            long_exit=_to_bool_array(long_exit, n),
            short_entry=_to_bool_array(short_entry, n),
            short_exit=_to_bool_array(short_exit, n),
            initial_capital=eff_cap,
            fee_bps=eff_fee,
            slippage_bps=eff_slip,
            stop_loss_pct=float(stop_loss_pct) if stop_loss_pct is not None else None,
            take_profit_pct=float(take_profit_pct) if take_profit_pct is not None else None,
            qty_pct=float(qty_pct),
        )
        return backtest_result["metrics"]

    safe_builtins: dict[str, Any] = {
        "abs": abs,
        "all": all,
        "any": any,
        "bool": bool,
        "dict": dict,
        "enumerate": enumerate,
        "filter": filter,
        "float": float,
        "int": int,
        "len": len,
        "list": list,
        "map": map,
        "max": max,
        "min": min,
        "pow": pow,
        "print": _safe_print,
        "range": range,
        "reversed": reversed,
        "round": round,
        "set": set,
        "sorted": sorted,
        "str": str,
        "sum": sum,
        "tuple": tuple,
        "zip": zip,
        "True": True,
        "False": False,
        "None": None,
    }

    exec_env: dict[str, Any] = {
        "__builtins__": safe_builtins,
        "np": np,
        "math": math,
        "ta": TaLibrary,
        "symbol": symbol,
        "timeframe": timeframe,
        "open": open_arr,
        "high": high_arr,
        "low": low_arr,
        "close": close_arr,
        "volume": vol_arr,
        "delta": delta_arr,
        "time": np.asarray(time_ms_list, dtype=np.int64),
        "plot": _plot,
        "signal": _signal,
        "backtest": _backtest,
    }

    compiled = compile(tree, "<python-studio>", "exec")
    try:
        exec(compiled, exec_env, exec_env)
    except PythonScriptExecutionError:
        raise
    except Exception as exc:
        raise PythonScriptExecutionError(f"{type(exc).__name__}: {exc}") from exc

    # Auto-run backtest if script defined long_entry/short_entry in backtest mode without calling backtest()
    if backtest_result is None and mode == "backtest":
        le = exec_env.get("long_entry")
        se = exec_env.get("short_entry")
        if le is not None or se is not None:
            _backtest(
                long_entry=le,
                long_exit=exec_env.get("long_exit"),
                short_entry=se,
                short_exit=exec_env.get("short_exit"),
                stop_loss_pct=exec_env.get("stop_loss_pct"),
                take_profit_pct=exec_env.get("take_profit_pct"),
            )

    combined_markers = list(markers)
    if backtest_result is not None:
        combined_markers.extend(backtest_result["markers"])

    elapsed_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
    return {
        "ok": True,
        "symbol": symbol,
        "timeframe": timeframe,
        "candleCount": n,
        "startTimeSec": time_sec_list[0] if time_sec_list else None,
        "endTimeSec": time_sec_list[-1] if time_sec_list else None,
        "elapsedMs": elapsed_ms,
        "plots": plots,
        "markers": combined_markers,
        "logs": logs,
        "backtest": backtest_result,
    }
