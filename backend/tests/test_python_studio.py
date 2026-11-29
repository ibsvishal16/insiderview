import math
import pytest

from app.scripting import (
    BUILTIN_PYTHON_SCRIPTS,
    PythonScriptExecutionError,
    execute_python_script,
)


def _sample_candles(count: int = 120) -> list[dict]:
    base_ms = 1_700_000_000_000
    out: list[dict] = []
    for i in range(count):
        # Smooth oscillating trend so crossovers & RSI reversals trigger reliably
        wave = math.sin(i / 6.0) * 12.0 + (i * 0.25)
        op = 100.0 + wave
        cl = 100.0 + math.sin((i + 0.6) / 6.0) * 12.0 + (i * 0.25)
        hi = max(op, cl) + 1.8
        lo = min(op, cl) - 1.8
        out.append(
            {
                "openTimeMs": base_ms + i * 3_600_000,
                "open": round(op, 4),
                "high": round(hi, 4),
                "low": round(lo, 4),
                "close": round(cl, 4),
                "volume": 1000.0 + (i % 15) * 80.0,
            }
        )
    return out


@pytest.mark.parametrize(
    "bad_code",
    [
        "import os\nplot(close)",
        "from sys import path\nplot(close)",
        "open('secret.txt', 'w')",
        "eval('1+1')",
        "x = close.__class__.__bases__",
    ],
)
def test_sandbox_blocks_unsafe_python_constructs(bad_code: str) -> None:
    candles = _sample_candles(40)
    with pytest.raises(PythonScriptExecutionError):
        execute_python_script(code=bad_code, candles=candles)


def test_executes_builtin_backtest_template_with_metrics_trades_and_plots() -> None:
    candles = _sample_candles(120)
    ema_tpl = next(t for t in BUILTIN_PYTHON_SCRIPTS if t["id"] == "tpl_ema_cross_strategy")
    res = execute_python_script(
        code=ema_tpl["code"],
        candles=candles,
        symbol="SOLUSDT",
        timeframe="1h",
        mode="backtest",
        initial_capital=100_000.0,
        fee_bps=4.0,
        slippage_bps=2.0,
    )
    assert res["ok"] is True
    assert res["candleCount"] == 120
    assert len(res["plots"]) == 2
    assert res["plots"][0]["name"] == "EMA 9"
    assert res["plots"][1]["name"] == "EMA 21"
    bt = res["backtest"]
    assert bt is not None
    assert bt["metrics"]["totalTrades"] > 0
    assert bt["metrics"]["initialCapital"] == 100_000.0
    assert len(bt["trades"]) == bt["metrics"]["totalTrades"]
    assert len(bt["equityCurve"]) == 120
    assert len(res["markers"]) >= 2


def test_executes_supertrend_vwap_indicator_and_signals() -> None:
    candles = _sample_candles(100)
    st_tpl = next(t for t in BUILTIN_PYTHON_SCRIPTS if t["id"] == "tpl_supertrend_vwap")
    res = execute_python_script(
        code=st_tpl["code"],
        candles=candles,
        symbol="BTCUSDT",
        timeframe="30m",
        mode="indicator",
    )
    assert res["ok"] is True
    assert len(res["plots"]) == 2
    assert res["plots"][0]["overlay"] is True
    assert res["backtest"] is None
    assert len(res["logs"]) == 1


def test_executes_delta_histogram_bar_indicator_template() -> None:
    candles = _sample_candles(60)
    # Provide an explicit exact footprint delta on last bar to verify enrichment pass-through
    candles[-1]["delta"] = -425.5
    delta_tpl = next(t for t in BUILTIN_PYTHON_SCRIPTS if t["id"] == "tpl_delta_histogram")
    res = execute_python_script(
        code=delta_tpl["code"],
        candles=candles,
        symbol="SOLUSDT",
        timeframe="15m",
        mode="indicator",
    )
    assert res["ok"] is True
    assert len(res["plots"]) == 2
    hist_plot = res["plots"][0]
    assert hist_plot["name"] == "Delta Bars"
    assert hist_plot["plotType"] == "histogram"
    assert hist_plot["overlay"] is False
    assert hist_plot["data"][-1]["value"] == -425.5
    assert hist_plot["data"][-1]["color"] == "#F23645"
    assert any(pt.get("color") == "#089981" for pt in hist_plot["data"])
