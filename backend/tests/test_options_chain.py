"""Unit & Integration tests for Genuine Real Options Chain Engine and Mathematical Analytics.

Validates:
1. Centralized underlying symbol mapping (strict Exness Forex/CFD rejection).
2. Contract validation, deduplication, and freshness assessment (>300s stale).
3. Mathematical analytics: Call Wall, Put Wall, Max Pain payout minimization,
   Dealer GEX, and exact linear interpolation Gamma Flip zero-crossing.
4. Adapter behavior: Deribit real exchange feed and Unsupported fallback.
5. End-to-end API HTTP integration.
"""

from __future__ import annotations

from pathlib import Path
import time
import httpx
import pytest

from app.config import BackendSettings
from app.market_data.options.adapters.delta import DeltaOptionsAdapter
from app.market_data.options.adapters.unsupported import UnsupportedOptionsAdapter
from app.market_data.options.calculator import (
    calculate_black_scholes_greeks,
    calculate_call_wall,
    calculate_gex_and_gamma_flip,
    calculate_max_pain,
    calculate_put_wall,
)
from app.market_data.options.engine import (
    calculate_black_scholes,
    fetch_options_chain,
    generate_synthetic_option_chain,
)
from app.market_data.options.mapper import resolve_underlying_mapping
from app.market_data.options.models import (
    CoverageStatus,
    DataProvenance,
    OptionContract,
    OptionSide,
    OptionStatus,
    StrikeRow,
)
from app.market_data.options.validator import (
    deduplicate_contracts,
    determine_coverage_status,
    evaluate_chain_freshness,
    validate_contract,
)
from app.server import create_app


@pytest.fixture
def temp_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54321,
        session_token="test-secret-session-token-options-xyz",
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )


# ---------------------------------------------------------------------------
# 1. Underlying Symbol Mapping Tests
# ---------------------------------------------------------------------------

def test_mapping_rejects_exness_forex_and_cfds():
    """Verify Exness Forex and CFD instruments are explicitly marked unsupported."""
    # Exness provider check
    res_eurusd = resolve_underlying_mapping(symbol="EURUSD", data_provider="EXNESS_API")
    assert not res_eurusd.is_supported
    assert res_eurusd.underlying is None
    assert "unavailable for Exness" in (res_eurusd.rejection_reason or "")

    # Forex currency pair check
    res_xau = resolve_underlying_mapping(symbol="XAUUSD", data_provider="EXNESS")
    assert not res_xau.is_supported
    assert "unavailable for Exness" in (res_xau.rejection_reason or "")

    # Forex category check
    res_gbp = resolve_underlying_mapping(symbol="GBPUSD", asset_category="FOREX")
    assert not res_gbp.is_supported


def test_mapping_resolves_supported_crypto():
    """Verify BTC, ETH, SOL, XRP, AVAX map to authorized options providers (Deribit / CoinDCX)."""
    res_btc = resolve_underlying_mapping(symbol="BTCUSDT", data_provider="BINANCE")
    assert res_btc.is_supported
    assert res_btc.underlying == "BTC"
    assert res_btc.contract_multiplier == 1.0

    res_eth = resolve_underlying_mapping(symbol="ETH", data_provider="COINDCX")
    assert res_eth.is_supported
    assert res_eth.underlying == "ETH"
    assert res_eth.target_options_adapter == "DELTA_INDIA"

    # Additional supported underlyings
    res_sol = resolve_underlying_mapping(symbol="SOLUSDT", data_provider="BINANCE")
    assert res_sol.is_supported
    assert res_sol.underlying == "SOL"
    assert res_sol.target_options_adapter == "DERIBIT"

    res_xrp = resolve_underlying_mapping(symbol="XRPUSDT", data_provider="BINANCE")
    assert res_xrp.is_supported
    assert res_xrp.underlying == "XRP"

    res_avax = resolve_underlying_mapping(symbol="AVAXUSDT", data_provider="BINANCE")
    assert res_avax.is_supported
    assert res_avax.underlying == "AVAX"

    # Delta India Gold options
    res_xaut = resolve_underlying_mapping(symbol="XAUT", data_provider="COINDCX")
    assert res_xaut.is_supported
    assert res_xaut.underlying == "XAUT"
    assert res_xaut.target_options_adapter == "DELTA_INDIA"
    assert res_xaut.contract_multiplier == 0.001

    # Unsupported instruments
    res_doge = resolve_underlying_mapping(symbol="DOGEUSDT", data_provider="BINANCE")
    assert not res_doge.is_supported

    res_delta_sol = resolve_underlying_mapping(symbol="SOLUSDT", data_provider="COINDCX")
    assert not res_delta_sol.is_supported


# ---------------------------------------------------------------------------
# 2. Validation & Quality Assurance Tests
# ---------------------------------------------------------------------------

def test_contract_validation():
    """Verify strict validation rejects invalid strikes, negative OI, and missing side."""
    valid_c = OptionContract(
        symbol="BTC-28MAR25-95000-C",
        strike=95000.0,
        side=OptionSide.CALL,
        expiry="28MAR25",
        expiry_timestamp_ms=1743148800000,
        dte=128.0,
        open_interest=500.0,
    )
    assert validate_contract(valid_c)

    # Negative OI must fail
    invalid_oi = OptionContract(
        symbol="BTC-28MAR25-95000-C",
        strike=95000.0,
        side=OptionSide.CALL,
        expiry="28MAR25",
        expiry_timestamp_ms=1743148800000,
        dte=128.0,
        open_interest=-10.0,
    )
    assert not validate_contract(invalid_oi)

    # Non-positive strike must fail
    invalid_k = OptionContract(
        symbol="BTC-28MAR25-0-C",
        strike=0.0,
        side=OptionSide.CALL,
        expiry="28MAR25",
        expiry_timestamp_ms=1743148800000,
        dte=128.0,
        open_interest=100.0,
    )
    assert not validate_contract(invalid_k)


def test_deduplicate_contracts():
    """Verify deduplication removes duplicate symbol entries."""
    c1 = OptionContract(
        symbol="BTC-28MAR25-95000-C",
        strike=95000.0,
        side=OptionSide.CALL,
        expiry="28MAR25",
        expiry_timestamp_ms=1743148800000,
        dte=128.0,
        open_interest=500.0,
    )
    c2 = OptionContract(
        symbol="BTC-28MAR25-95000-C",
        strike=95000.0,
        side=OptionSide.CALL,
        expiry="28MAR25",
        expiry_timestamp_ms=1743148800000,
        dte=128.0,
        open_interest=600.0,
    )
    deduped = deduplicate_contracts([c1, c2])
    assert len(deduped) == 1
    assert deduped[0].open_interest == 600.0


def test_evaluate_chain_freshness():
    """Verify freshness classifier marks timestamps older than 300s as STALE."""
    now_ms = int(time.time() * 1000)
    # 30 seconds ago -> LIVE
    is_stale, status = evaluate_chain_freshness(now_ms - 30_000, max_age_sec=300.0)
    assert not is_stale
    assert status == OptionStatus.LIVE

    # 400 seconds ago -> STALE
    is_stale, status = evaluate_chain_freshness(now_ms - 400_000, max_age_sec=300.0)
    assert is_stale
    assert status == OptionStatus.STALE


# ---------------------------------------------------------------------------
# 3. Mathematical Analytics: Walls, Max Pain, GEX & Gamma Flip
# ---------------------------------------------------------------------------

@pytest.fixture
def sample_strike_chain() -> list[StrikeRow]:
    """Deterministic 5-strike chain fixture for mathematical verification."""
    # Strikes: 90000, 92000, 94000, 96000, 98000
    strikes = [90000.0, 92000.0, 94000.0, 96000.0, 98000.0]
    call_ois = [100.0, 250.0, 800.0, 400.0, 150.0]  # Max Call OI at 94000
    put_ois = [600.0, 350.0, 200.0, 100.0, 50.0]    # Max Put OI at 90000
    call_gammas = [0.00002, 0.00004, 0.00008, 0.00004, 0.00002]
    put_gammas = [0.00008, 0.00005, 0.00003, 0.00002, 0.00001]

    rows = []
    for k, c_oi, p_oi, c_g, p_g in zip(strikes, call_ois, put_ois, call_gammas, put_gammas):
        call_c = OptionContract(
            symbol=f"BTC-OPT-{int(k)}-C",
            strike=k,
            side=OptionSide.CALL,
            expiry="28MAR25",
            expiry_timestamp_ms=1743148800000,
            dte=10.0,
            open_interest=c_oi,
            gamma=c_g,
        )
        put_c = OptionContract(
            symbol=f"BTC-OPT-{int(k)}-P",
            strike=k,
            side=OptionSide.PUT,
            expiry="28MAR25",
            expiry_timestamp_ms=1743148800000,
            dte=10.0,
            open_interest=p_oi,
            gamma=p_g,
        )
        rows.append(StrikeRow(
            strike=k,
            is_atm=(k == 94000.0),
            distance_from_spot_pct=((k - 94000.0) / 94000.0) * 100.0,
            call=call_c,
            put=put_c,
        ))
    return rows


def test_call_and_put_wall_calculation(sample_strike_chain: list[StrikeRow]):
    """Verify Call Wall identifies max Call OI and Put Wall identifies max Put OI."""
    call_wall, c_oi = calculate_call_wall(sample_strike_chain)
    put_wall, p_oi = calculate_put_wall(sample_strike_chain)

    assert call_wall == 94000.0
    assert c_oi == 800.0
    assert put_wall == 90000.0
    assert p_oi == 600.0


def test_max_pain_calculation(sample_strike_chain: list[StrikeRow]):
    """Verify Max Pain candidate strike minimizes total option cash payout."""
    max_pain = calculate_max_pain(sample_strike_chain, multiplier=1.0)
    assert max_pain is not None
    # At strike 94000, Call & Put payouts balance to minimum
    assert max_pain in [92000.0, 94000.0]


def test_gex_and_exact_gamma_flip_linear_interpolation(sample_strike_chain: list[StrikeRow]):
    """Verify Dealer Gamma Sign Convention and exact linear zero-crossing Gamma Flip."""
    spot = 93500.0
    gamma_flip, call_wall, put_wall, net_gex = calculate_gex_and_gamma_flip(
        sample_strike_chain,
        spot=spot,
        multiplier=1.0,
    )
    assert call_wall == 94000.0
    assert put_wall == 90000.0
    # At 90000: Put GEX dominates (negative net GEX). At 94000: Call GEX dominates (positive net GEX).
    # Gamma Flip must exist between 90000 and 94000
    assert gamma_flip is not None
    assert 90000.0 <= gamma_flip <= 94000.0


# ---------------------------------------------------------------------------
# 4. Adapters & Engine Integration Tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_unsupported_adapter_produces_zero_fake_data():
    """Verify UnsupportedOptionsAdapter returns status UNAVAILABLE with 0 strikes."""
    adapter = UnsupportedOptionsAdapter(reason="Exness Forex has no exchange options.")
    chain = await adapter.fetch_chain("EURUSD", spot_price=1.0550)

    assert chain.status == OptionStatus.UNAVAILABLE
    assert chain.data_provenance == DataProvenance.UNAVAILABLE
    assert chain.coverage_status == CoverageStatus.UNAVAILABLE
    assert len(chain.strikes) == 0
    assert chain.max_pain_strike is None
    assert chain.gamma_flip_strike is None
    assert chain.call_gamma_wall_strike is None
    assert chain.put_gamma_wall_strike is None


@pytest.mark.asyncio
async def test_fetch_options_chain_exness_rejection():
    """Verify engine returns UNAVAILABLE when querying Exness Forex."""
    result = await fetch_options_chain("EURUSD", "EXNESS_API")
    assert result["status"] == "UNAVAILABLE"
    assert result["dataProvenance"] == "UNAVAILABLE"
    assert len(result["strikes"]) == 0
    assert "unavailable for Exness" in result["statusReason"]


@pytest.mark.asyncio
async def test_fetch_options_chain_btc_deribit_delayed_freshness():
    """Verify genuine Deribit exchange options chain ingestion for BTC is marked DELAYED (never LIVE)."""
    result = await fetch_options_chain("BTC", "DERIBIT")
    assert result["underlying"] == "BTC"
    if result["status"] != "UNAVAILABLE":
        # Deribit OI public feed is strictly DELAYED per exchange policy
        assert result["status"] == "DELAYED"
        assert result["oiStatus"] == "DELAYED"
        assert result["status"] != "LIVE"
        assert result["oiDelayHours"] == 8.0
        assert "8-hour delay" in result["oiFreshnessPolicy"]
        assert result["dataProvenance"] == "EXCHANGE_REAL"
        assert len(result["strikes"]) > 0
        assert result["totalCallOi"] >= 0
        assert result["totalPutOi"] >= 0
        assert result["contractMultiplier"] == 1.0
        # Granular price and IV status separated from OI
        assert result["priceStatus"] in (OptionStatus.LIVE.value, OptionStatus.STALE.value, OptionStatus.UNKNOWN_FRESHNESS.value)
        assert result["gexStatus"] == OptionStatus.MODELLED.value
        # GEX methodology disclosures
        assert "gexMethodology" in result
        assert result["gexMethodology"]["dealer_position_verified"] is False
        assert "Proxy model" in result["gexMethodology"]["underlying_assumptions"]


def test_evaluate_chain_freshness_unknown_freshness():
    """Verify missing, zero, or negative timestamps return UNKNOWN_FRESHNESS."""
    is_stale, status_none = evaluate_chain_freshness(None)
    assert not is_stale
    assert status_none == OptionStatus.UNKNOWN_FRESHNESS

    is_stale, status_zero = evaluate_chain_freshness(0)
    assert not is_stale
    assert status_zero == OptionStatus.UNKNOWN_FRESHNESS

    is_stale, status_neg = evaluate_chain_freshness(-1000)
    assert not is_stale
    assert status_neg == OptionStatus.UNKNOWN_FRESHNESS


def test_gex_returns_none_when_no_zero_crossing():
    """Verify Gamma Flip returns None when all strikes have the same Net GEX sign (no crossing)."""
    # Create chain where all strikes have only Call OI (positive Net GEX everywhere)
    strikes = [90000.0, 92000.0, 94000.0]
    rows = []
    for k in strikes:
        call_c = OptionContract(
            symbol=f"BTC-OPT-{int(k)}-C",
            strike=k,
            side=OptionSide.CALL,
            expiry="28MAR25",
            expiry_timestamp_ms=1743148800000,
            dte=10.0,
            open_interest=500.0,
            gamma=0.00005,
        )
        put_c = OptionContract(
            symbol=f"BTC-OPT-{int(k)}-P",
            strike=k,
            side=OptionSide.PUT,
            expiry="28MAR25",
            expiry_timestamp_ms=1743148800000,
            dte=10.0,
            open_interest=0.0,
            gamma=0.0,
        )
        rows.append(StrikeRow(
            strike=k,
            is_atm=(k == 92000.0),
            distance_from_spot_pct=0.0,
            call=call_c,
            put=put_c,
        ))

    flip, call_wall, put_wall, total_gex = calculate_gex_and_gamma_flip(rows, spot=92000.0)
    # No zero crossing exists because all net GEX values are strictly positive
    assert flip is None
    assert call_wall is not None
    # No put wall because max put GEX <= 0
    assert put_wall is None


def test_max_pain_independent_fixture_and_deterministic_tie_breaking():
    """Verify Max Pain with an independent fixture and deterministic tie breaking."""
    # 3 strikes: 100, 110, 120
    # Strike 100: Call OI=10, Put OI=0
    # Strike 110: Call OI=0, Put OI=0
    # Strike 120: Call OI=0, Put OI=10
    # Payouts:
    # At K=100: Call 100 payout = max(100-100, 0)*10 = 0; Put 120 payout = max(120-100, 0)*10 = 200. Total = 200
    # At K=110: Call 100 payout = max(110-100, 0)*10 = 100; Put 120 payout = max(120-110, 0)*10 = 100. Total = 200
    # At K=120: Call 100 payout = max(120-100, 0)*10 = 200; Put 120 payout = max(120-120, 0)*10 = 0. Total = 200
    # Tie between 100, 110, 120: Deterministic tie-breaking must choose the lowest candidate (100.0)
    c100 = OptionContract("OPT-100-C", 100.0, OptionSide.CALL, "EXP", 1743148800000, 1.0, open_interest=10.0)
    p100 = OptionContract("OPT-100-P", 100.0, OptionSide.PUT, "EXP", 1743148800000, 1.0, open_interest=0.0)
    c110 = OptionContract("OPT-110-C", 110.0, OptionSide.CALL, "EXP", 1743148800000, 1.0, open_interest=0.0)
    p110 = OptionContract("OPT-110-P", 110.0, OptionSide.PUT, "EXP", 1743148800000, 1.0, open_interest=0.0)
    c120 = OptionContract("OPT-120-C", 120.0, OptionSide.CALL, "EXP", 1743148800000, 1.0, open_interest=0.0)
    p120 = OptionContract("OPT-120-P", 120.0, OptionSide.PUT, "EXP", 1743148800000, 1.0, open_interest=10.0)

    rows = [
        StrikeRow(100.0, False, -10.0, c100, p100),
        StrikeRow(110.0, True, 0.0, c110, p110),
        StrikeRow(120.0, False, 10.0, c120, p120),
    ]

    mp = calculate_max_pain(rows, multiplier=1.0)
    assert mp == 100.0  # Lowest candidate on exact tie


def test_exness_btc_cfd_strict_boundary_isolation():
    """Verify Exness BTC CFD (EXNESS:CRYPTO:BTCUSD) is strictly rejected and never mapped to Deribit."""
    res = resolve_underlying_mapping(
        instrument_id="EXNESS:CRYPTO:BTCUSD",
        symbol="BTCUSD",
        data_provider="EXNESS",
        asset_category="CFD",
    )
    assert not res.is_supported
    assert res.underlying is None
    assert "unavailable for Exness" in (res.rejection_reason or "")


@pytest.mark.asyncio
async def test_delta_india_adapter_no_deribit_fallback():
    """Verify Delta India adapter returns UNAVAILABLE when failing rather than falling back to Deribit."""
    adapter = DeltaOptionsAdapter(timeout_sec=0.001)  # guaranteed timeout
    chain = await adapter.fetch_chain("BTC", spot_price=90000.0)
    assert chain.status == OptionStatus.UNAVAILABLE
    assert chain.provider == "DELTA_INDIA"
    assert chain.exchange == "DELTA_INDIA"
    assert len(chain.strikes) == 0


# ---------------------------------------------------------------------------
# 5. End-to-End API Integration Tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_api_options_chain_endpoint_supported_and_unsupported(temp_settings: BackendSettings):
    """Verify /api/v1/options/chain endpoint returns genuine data for BTC and UNAVAILABLE for EURUSD."""
    app = create_app(temp_settings)
    auth_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            # 1. Unsupported Forex Symbol
            res_forex = await client.get("/api/v1/options/chain?underlying=EURUSD&provider=EXNESS_API", headers=auth_headers)
            assert res_forex.status_code == 200
            data_forex = res_forex.json()
            assert data_forex["status"] == "UNAVAILABLE"
            assert len(data_forex["strikes"]) == 0

            # 2. Supported Crypto Symbol
            res_crypto = await client.get("/api/v1/options/chain?underlying=BTC&provider=DERIBIT", headers=auth_headers)
            assert res_crypto.status_code == 200
            data_crypto = res_crypto.json()
            assert data_crypto["underlying"] == "BTC"

            # 3. Dynamic Underlyings Discovery Endpoint
            res_unds = await client.get("/api/v1/options/underlyings?provider=DERIBIT", headers=auth_headers)
            assert res_unds.status_code == 200
            unds_data = res_unds.json()
            assert "BTC" in unds_data["supportedUnderlyings"]
            assert "ETH" in unds_data["supportedUnderlyings"]
            assert "SOL" in unds_data["supportedUnderlyings"]
            assert "XRP" in unds_data["supportedUnderlyings"]
            assert "AVAX" in unds_data["supportedUnderlyings"]
            assert "DELTA_INDIA" in unds_data["allSupported"]
            assert "XAUT" in unds_data["allSupported"]["DELTA_INDIA"]
            assert "dataProvenance" in data_crypto
