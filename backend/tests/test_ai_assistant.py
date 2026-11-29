import pytest

from app.ai import (
    build_normal_mode_reply,
    chat_with_gemini_assistant,
    extract_python_code_block,
    mask_api_key,
)
from app.scripting import execute_python_script


def test_mask_and_extract_python_code_block() -> None:
    assert mask_api_key("") == ""
    assert mask_api_key("AIzaSyABC12345678XYZ") == "AIza••••••••8XYZ"

    md = "Here is your script:\n```python\nplot(ta.ema(close, 9), name='EMA 9')\n```\nEnjoy!"
    assert extract_python_code_block(md) == "plot(ta.ema(close, 9), name='EMA 9')"


@pytest.mark.asyncio
async def test_normal_mode_generates_runnable_delta_and_ema_scripts() -> None:
    delta_reply = await chat_with_gemini_assistant(
        message="delta bar histogram indicator banao",
        mode="normal",
        chart_context={"symbol": "SOLUSDT", "timeframe": "15m"},
    )
    assert delta_reply["ok"] is True
    assert delta_reply["modeUsed"] == "normal"
    assert delta_reply["suggestedMode"] == "indicator"
    assert delta_reply["suggestedCode"] is not None

    ema_reply = await chat_with_gemini_assistant(
        message="ema crossover strategy code do",
        mode="normal",
        chart_context={"symbol": "BTCUSDT", "timeframe": "1h"},
    )
    assert ema_reply["ok"] is True
    assert ema_reply["suggestedMode"] == "backtest"
    assert "backtest(" in ema_reply["suggestedCode"]

    # Verify generated Python code executes cleanly inside the sandbox
    candles = [
        {
            "openTimeMs": 1_700_000_000_000 + i * 3_600_000,
            "open": 100.0 + i * 0.5,
            "high": 102.0 + i * 0.5,
            "low": 99.0 + i * 0.5,
            "close": 101.0 + (2.0 if i % 5 == 0 else -1.0),
            "volume": 500.0 + i * 10,
        }
        for i in range(45)
    ]
    run_out = execute_python_script(code=delta_reply["suggestedCode"], candles=candles, mode="indicator")
    assert run_out["ok"] is True
    assert run_out["plots"][0]["plotType"] == "histogram"


@pytest.mark.asyncio
async def test_normal_mode_explains_software_tools() -> None:
    fp_help = build_normal_mode_reply("footprint aur heatmap kaise use kare?", {"symbol": "BTCUSDT"})
    assert "Footprint" in fp_help["reply"]

    hm_help = build_normal_mode_reply("heatmap spoof wall kaise read kare?", {"symbol": "BTCUSDT"})
    assert "Min Wall Age" in hm_help["reply"]


@pytest.mark.asyncio
async def test_api_mode_requires_key_cleanly_without_crash() -> None:
    res = await chat_with_gemini_assistant(
        message="Explain RSI",
        mode="api",
        api_key="",
    )
    assert res["ok"] is False
    assert res["modeUsed"] == "api"
    assert "API Key" in res["reply"]
