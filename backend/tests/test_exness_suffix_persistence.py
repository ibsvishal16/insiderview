import pytest
from app.market_data import MarketDataService
from app.market_data.exness.config import ExnessConfig

def test_exness_config_preserves_empty_symbol_suffix():
    """Verify ExnessConfig does not convert empty string suffix to None or 'm'."""
    cfg = ExnessConfig(symbol_suffix="")
    assert cfg.symbol_suffix == ""
    assert cfg.to_safe_dict()["symbolSuffix"] == ""

    cfg_spaces = ExnessConfig(symbol_suffix="   ")
    assert cfg_spaces.symbol_suffix == ""

    cfg_custom = ExnessConfig(symbol_suffix="raw")
    assert cfg_custom.symbol_suffix == "raw"

@pytest.mark.asyncio
async def test_exness_runtime_credential_injection_does_not_reset_suffix():
    """Verify runtime credential injection does not overwrite empty suffix with 'm'."""
    svc = MarketDataService()
    svc.exness_provider.update_config(ExnessConfig(symbol_suffix=""))
    assert svc.get_exness_config_view()["symbolSuffix"] == ""

    await svc.set_exness_runtime_credentials(
        api_key="mock_key",
        api_secret="mock_secret",
        account_id="12345",
    )
    view = svc.get_exness_config_view()
    assert view["symbolSuffix"] == ""
