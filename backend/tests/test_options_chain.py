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
from app.market_data.options.adapters.nse import IST, NseOptionsAdapter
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

    res_coindcx_sol = resolve_underlying_mapping(symbol="SOLUSDT", data_provider="COINDCX")
    assert res_coindcx_sol.is_supported
    assert res_coindcx_sol.underlying == "SOL"
    assert res_coindcx_sol.target_options_adapter == "DERIBIT"

    res_coindcx_sol_dash = resolve_underlying_mapping(symbol="B-SOL_USDT", data_provider="COINDCX")
    assert res_coindcx_sol_dash.is_supported
    assert res_coindcx_sol_dash.underlying == "SOL"

    res_coindcx_avax = resolve_underlying_mapping(symbol="AVAX", data_provider="COINDCX")
    assert not res_coindcx_avax.is_supported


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
    """Verify genuine Deribit exchange options chain ingestion for BTC is marked LIVE when fresh."""
    result = await fetch_options_chain("BTC", "DERIBIT")
    assert result["underlying"] == "BTC"
    if result["status"] != "UNAVAILABLE":
        # Deribit real-time OI exchange feed is LIVE with 0.0h delay
        assert result["status"] in ("LIVE", "DELAYED")
        assert result["oiStatus"] in ("LIVE", "DELAYED")
        assert result["oiDelayHours"] in (0.0, None)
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

            # 4. NSE Supported Underlyings Discovery Endpoint
            res_nse_unds = await client.get("/api/v1/options/underlyings?provider=NSE", headers=auth_headers)
            assert res_nse_unds.status_code == 200
            nse_unds_data = res_nse_unds.json()
            assert "NIFTY" in nse_unds_data["supportedUnderlyings"]
            assert "BANKNIFTY" in nse_unds_data["supportedUnderlyings"]
            assert "MIDCPNIFTY" in nse_unds_data["supportedUnderlyings"]
            assert "RELIANCE" in nse_unds_data["supportedUnderlyings"]
            assert "NSE" in nse_unds_data["allSupported"]


def test_mapping_resolves_nse_indices_and_fo_equities():
    """Verify NSE indices & F&O stocks resolve to NSE adapter without corrupting 'M' in MIDCPNIFTY/MARUTI."""
    res_nifty = resolve_underlying_mapping(symbol="NIFTY 50", data_provider="NSE", asset_category="INDEX")
    assert res_nifty.is_supported
    assert res_nifty.underlying == "NIFTY"
    assert res_nifty.target_options_adapter == "NSE"
    assert res_nifty.quote_currency == "INR"
    assert res_nifty.contract_multiplier == 75.0

    res_mid = resolve_underlying_mapping(symbol="MIDCPNIFTY", data_provider="NSE")
    assert res_mid.is_supported
    assert res_mid.underlying == "MIDCPNIFTY"
    assert res_mid.target_options_adapter == "NSE"
    assert res_mid.contract_multiplier == 120.0

    res_maruti = resolve_underlying_mapping(symbol="FYERS:STOCK:MARUTI-EQ", data_provider="FYERS", asset_category="EQUITY")
    assert res_maruti.is_supported
    assert res_maruti.underlying == "MARUTI"
    assert res_maruti.target_options_adapter == "NSE"
    assert res_maruti.quote_currency == "INR"
    assert res_maruti.contract_multiplier == 50.0

    res_rel = resolve_underlying_mapping(symbol="NSE:RELIANCE-EQ", data_provider="NSE", asset_category="EQUITY")
    assert res_rel.is_supported
    assert res_rel.underlying == "RELIANCE"
    assert res_rel.target_options_adapter == "NSE"

    res_bse_on_nse = resolve_underlying_mapping(symbol="SENSEX", data_provider="NSE", asset_category="INDEX")
    assert not res_bse_on_nse.is_supported


@pytest.mark.asyncio
async def test_nse_options_adapter_public_v3_normalization(monkeypatch):
    """Verify NseOptionsAdapter parses live NSE v3 JSON, preserves OI Change, INR currency, and Greeks."""
    from datetime import datetime
    now_ist_str = datetime.now(IST).strftime("%d-%b-%Y %H:%M:%S")

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "option-chain-contract-info" in url:
            return httpx.Response(
                200,
                json={"expiryDates": ["01-Dec-2026", "08-Dec-2026"], "strikePrice": ["25650", "25700", "25750"]},
            )
        if "option-chain-v3" in url:
            return httpx.Response(
                200,
                json={
                    "records": {
                        "underlyingValue": 25710.0,
                        "timestamp": now_ist_str,
                        "expiryDates": ["01-Dec-2026", "08-Dec-2026"],
                        "data": [
                            {
                                "strikePrice": 25650,
                                "CE": {
                                    "identifier": "OPTIDXNIFTY01-Dec-2026CE25650.00",
                                    "openInterest": 12000,
                                    "changeinOpenInterest": 1000,
                                    "pchangeinOpenInterest": 9.09,
                                    "totalTradedVolume": 45000,
                                    "impliedVolatility": 14.2,
                                    "lastPrice": 210.5,
                                    "buyPrice1": 210.0,
                                    "sellPrice1": 211.0,
                                },
                                "PE": {
                                    "identifier": "OPTIDXNIFTY01-Dec-2026PE25650.00",
                                    "openInterest": 35000,
                                    "changeinOpenInterest": 5000,
                                    "pchangeinOpenInterest": 16.67,
                                    "totalTradedVolume": 88000,
                                    "impliedVolatility": 14.8,
                                    "lastPrice": 115.0,
                                    "buyPrice1": 114.5,
                                    "sellPrice1": 115.5,
                                },
                            },
                            {
                                "strikePrice": 25700,
                                "CE": {
                                    "identifier": "OPTIDXNIFTY01-Dec-2026CE25700.00",
                                    "openInterest": 42000,
                                    "changeinOpenInterest": 1500,
                                    "pchangeinOpenInterest": 15.0,
                                    "totalTradedVolume": 125000,
                                    "impliedVolatility": 13.9,
                                    "lastPrice": 185.5,
                                    "buyPrice1": 185.0,
                                    "sellPrice1": 186.0,
                                },
                                "PE": {
                                    "identifier": "OPTIDXNIFTY01-Dec-2026PE25700.00",
                                    "openInterest": 41000,
                                    "changeinOpenInterest": 2500,
                                    "pchangeinOpenInterest": 6.49,
                                    "totalTradedVolume": 118000,
                                    "impliedVolatility": 14.1,
                                    "lastPrice": 142.0,
                                    "buyPrice1": 141.5,
                                    "sellPrice1": 142.5,
                                },
                            },
                            {
                                "strikePrice": 25750,
                                "CE": {
                                    "identifier": "OPTIDXNIFTY01-Dec-2026CE25750.00",
                                    "openInterest": 58000,
                                    "changeinOpenInterest": 8200,
                                    "pchangeinOpenInterest": 16.47,
                                    "totalTradedVolume": 140000,
                                    "impliedVolatility": 13.7,
                                    "lastPrice": 148.0,
                                    "buyPrice1": 147.5,
                                    "sellPrice1": 148.5,
                                },
                                "PE": {
                                    "identifier": "OPTIDXNIFTY01-Dec-2026PE25750.00",
                                    "openInterest": 18000,
                                    "changeinOpenInterest": -1200,
                                    "pchangeinOpenInterest": -6.25,
                                    "totalTradedVolume": 52000,
                                    "impliedVolatility": 14.0,
                                    "lastPrice": 165.0,
                                    "buyPrice1": 164.5,
                                    "sellPrice1": 165.5,
                                },
                            },
                        ],
                    }
                },
            )
        return httpx.Response(200, text="<html>ok</html>")

    real_async_client = httpx.AsyncClient
    mock_transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda *args, **kwargs: real_async_client(
            transport=mock_transport,
            timeout=kwargs.get("timeout", 10.0),
            headers=kwargs.get("headers"),
        ),
    )

    NseOptionsAdapter._shared_cookies = {"nseappid": "mock-cookie"}
    NseOptionsAdapter._cookie_fetched_at = time.time()

    adapter = NseOptionsAdapter()
    chain = await adapter.fetch_chain("NIFTY 50", expiry="01-Dec-2026")
    payload = chain.to_dict()

    assert chain.underlying == "NIFTY"
    assert chain.quote_currency == "INR"
    assert payload["quoteCurrency"] == "INR"
    assert chain.status == OptionStatus.LIVE
    assert chain.data_provenance == DataProvenance.EXCHANGE_REAL
    assert chain.selected_expiry == "01-Dec-2026"
    assert len(chain.strikes) == 3
    atm_row = next(s for s in chain.strikes if s.is_atm)
    assert atm_row.strike == 25700.0
    assert atm_row.call.oi_change == 1500.0
    assert atm_row.call.oi_change_pct == 15.0
    assert atm_row.call.delta is not None and 0.0 < atm_row.call.delta < 1.0
    assert chain.call_gamma_wall_strike == 25750.0
    assert chain.put_gamma_wall_strike == 25700.0
    assert chain.max_pain_strike == 25700.0


@pytest.mark.asyncio
async def test_nse_options_adapter_fyers_authenticated_and_api(temp_settings: BackendSettings, monkeypatch):
    """Verify FYERS authenticated option-chain-v3 parsing and HTTP /api/v1/options/chain?provider=NSE."""

    class FakeAuth:
        async def get_valid_token(self):
            return True, "valid-fyers-token", None

    class FakeConfig:
        is_configured = True
        auth_token_header = "APPID123:valid-fyers-token"

    class FakeFyersProvider:
        auth_manager = FakeAuth()
        config = FakeConfig()

        async def stop(self):
            return None

    def fyers_handler(request: httpx.Request) -> httpx.Response:
        if "api-t1.fyers.in/data/options-chain-v3" in str(request.url):
            return httpx.Response(
                200,
                json={
                    "s": "ok",
                    "data": {
                        "ltp": 1452.0,
                        "expiryData": [{"date": "01-Dec-2026", "timestamp": 1796117400}],
                        "optionsChain": [
                            {"strike_price": -1, "option_type": "", "ltp": 1452.0},
                            {
                                "strike_price": 1450,
                                "option_type": "CE",
                                "symbol": "NSE:RELIANCE26DEC1450CE",
                                "ltp": 38.5,
                                "bid": 38.2,
                                "ask": 38.8,
                                "oi": 250000,
                                "oich": 18420,
                                "volume": 95000,
                                "greeks": {"iv": 24.5, "delta": 0.54, "gamma": 0.008, "theta": -1.9, "vega": 1.4},
                            },
                            {
                                "strike_price": 1450,
                                "option_type": "PE",
                                "symbol": "NSE:RELIANCE26DEC1450PE",
                                "ltp": 32.0,
                                "bid": 31.8,
                                "ask": 32.3,
                                "oi": 210000,
                                "oich": 9400,
                                "volume": 72000,
                                "greeks": {"iv": 25.1, "delta": -0.46, "gamma": 0.008, "theta": -1.7, "vega": 1.4},
                            },
                        ],
                    },
                },
            )
        return httpx.Response(404)

    real_async_client = httpx.AsyncClient
    mock_transport = httpx.MockTransport(fyers_handler)

    def _patched_async_client(*args, **kwargs):
        if kwargs.get("transport") is None:
            kwargs["transport"] = mock_transport
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", _patched_async_client)

    adapter = NseOptionsAdapter(fyers_provider=FakeFyersProvider(), provider_label="FYERS")
    chain = await adapter.fetch_chain("RELIANCE")
    assert chain.source == "FYERS_V3_OPTIONS_API"
    assert chain.quote_currency == "INR"
    assert len(chain.strikes) == 1
    assert chain.strikes[0].call.oi_change == 18420.0
    assert chain.strikes[0].put.symbol == "NSE:RELIANCE26DEC1450PE"

    # Also verify /api/v1/options/chain HTTP route passes through NSE RELIANCE chain cleanly
    app = create_app(temp_settings)
    auth_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
    async with app.router.lifespan_context(app):
        app.state.market_service.fyers_provider = FakeFyersProvider()
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            res = await client.get("/api/v1/options/chain?underlying=RELIANCE&provider=NSE", headers=auth_headers)
            assert res.status_code == 200
            body = res.json()
            assert body["underlying"] == "RELIANCE"
            assert body["quoteCurrency"] == "INR"
            assert body["source"] == "FYERS_V3_OPTIONS_API"
            assert len(body["strikes"]) == 1


@pytest.mark.asyncio
async def test_nse_options_adapter_returns_full_strike_chain_and_max_fyers_strikecount(monkeypatch):
    """Verify NSE public returns full strike ladder (>81 strikes) and FYERS requests max strikecount=50."""
    from datetime import datetime

    now_ist_str = datetime.now(IST).strftime("%d-%b-%Y %H:%M:%S")
    strikes = [22000 + i * 50 for i in range(120)]

    def nse_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "contract-info" in url:
            return httpx.Response(200, json={"expiryDates": ["01-Dec-2026"], "strikePrice": [str(k) for k in strikes]})
        if "option-chain-v3" in url:
            rows = [
                {
                    "strikePrice": k,
                    "CE": {
                        "identifier": f"OPTIDXNIFTY01-Dec-2026CE{k}.00",
                        "openInterest": 10000,
                        "changeinOpenInterest": 500,
                        "pchangeinOpenInterest": 5.0,
                        "totalTradedVolume": 20000,
                        "impliedVolatility": 14.0,
                        "lastPrice": max(5.0, 25000.0 - k),
                        "buyPrice1": max(4.5, 24999.5 - k),
                        "sellPrice1": max(5.5, 25000.5 - k),
                    },
                    "PE": {
                        "identifier": f"OPTIDXNIFTY01-Dec-2026PE{k}.00",
                        "openInterest": 12000,
                        "changeinOpenInterest": 600,
                        "pchangeinOpenInterest": 5.2,
                        "totalTradedVolume": 22000,
                        "impliedVolatility": 14.5,
                        "lastPrice": max(5.0, k - 25000.0),
                        "buyPrice1": max(4.5, k - 25000.5),
                        "sellPrice1": max(5.5, k - 24999.5),
                    },
                }
                for k in strikes
            ]
            return httpx.Response(
                200,
                json={
                    "records": {
                        "underlyingValue": 25000.0,
                        "timestamp": now_ist_str,
                        "expiryDates": ["01-Dec-2026"],
                        "data": rows,
                    }
                },
            )
        return httpx.Response(200, text="<html>ok</html>")

    real_async_client = httpx.AsyncClient
    mock_transport = httpx.MockTransport(nse_handler)
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda *args, **kwargs: real_async_client(
            transport=mock_transport,
            timeout=kwargs.get("timeout", 10.0),
            headers=kwargs.get("headers"),
        ),
    )

    NseOptionsAdapter._shared_cookies = {"nseappid": "mock-cookie"}
    NseOptionsAdapter._cookie_fetched_at = time.time()

    nse_adapter = NseOptionsAdapter()
    full_chain = await nse_adapter.fetch_chain("NIFTY")
    assert len(full_chain.strikes) == 120
    assert full_chain.strikes[0].strike == 22000.0
    assert full_chain.strikes[-1].strike == 27950.0

    captured_strikecounts: list[str] = []

    class FakeAuth:
        async def get_valid_token(self):
            return True, "valid-fyers-token", None

    class FakeConfig:
        is_configured = True
        auth_token_header = "APPID123:valid-fyers-token"

    class FakeFyersProvider:
        auth_manager = FakeAuth()
        config = FakeConfig()

    def fyers_handler(request: httpx.Request) -> httpx.Response:
        if "api-t1.fyers.in/data/options-chain-v3" in str(request.url):
            captured_strikecounts.append(request.url.params.get("strikecount", ""))
            return httpx.Response(
                200,
                json={
                    "s": "ok",
                    "data": {
                        "ltp": 25000.0,
                        "expiryData": [{"date": "01-Dec-2026", "timestamp": 1796117400}],
                        "optionsChain": [
                            {"strike_price": 25000, "option_type": "CE", "symbol": "NSE:NIFTY25000CE", "ltp": 150.0, "oi": 1000, "volume": 500},
                            {"strike_price": 25000, "option_type": "PE", "symbol": "NSE:NIFTY25000PE", "ltp": 145.0, "oi": 1000, "volume": 500},
                        ],
                    },
                },
            )
        return httpx.Response(404)

    fyers_transport = httpx.MockTransport(fyers_handler)
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda *args, **kwargs: real_async_client(
            transport=fyers_transport,
            timeout=kwargs.get("timeout", 10.0),
            headers=kwargs.get("headers"),
        ),
    )
    fyers_adapter = NseOptionsAdapter(fyers_provider=FakeFyersProvider(), provider_label="FYERS")
    await fyers_adapter.fetch_chain("NIFTY")
    assert captured_strikecounts == ["50"]


@pytest.mark.asyncio
async def test_nse_options_adapter_uses_real_fyers_auth_manager_headers(monkeypatch):
    """Verify NseOptionsAdapter uses auth_manager.get_auth_headers() with real FyersConfig (no AttributeError)."""
    from app.market_data.fyers.auth import FyersAuthManager
    from app.market_data.fyers.config import FyersConfig

    cfg = FyersConfig(
        enabled=True,
        app_id="TESTAPP-100",
        access_token="live-fyers-access-token-1234567890",
    )
    auth_mgr = FyersAuthManager(cfg)

    class RealAuthFyersProvider:
        config = cfg
        auth_manager = auth_mgr

    captured_auth_headers: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_auth_headers.append(request.headers.get("Authorization", ""))
        return httpx.Response(
            200,
            json={
                "s": "ok",
                "data": {
                    "ltp": 25710.0,
                    "expiryData": [{"date": "01-Dec-2026", "timestamp": 1796117400}],
                    "optionsChain": [
                        {"strike_price": 25700, "option_type": "CE", "symbol": "NSE:NIFTY26DEC25700CE", "ltp": 185.0, "oi": 50000, "volume": 12000},
                        {"strike_price": 25700, "option_type": "PE", "symbol": "NSE:NIFTY26DEC25700PE", "ltp": 140.0, "oi": 48000, "volume": 11000},
                    ],
                },
            },
        )

    real_async_client = httpx.AsyncClient
    mock_transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda *args, **kwargs: real_async_client(
            transport=mock_transport,
            timeout=kwargs.get("timeout", 10.0),
            headers=kwargs.get("headers"),
        ),
    )

    adapter = NseOptionsAdapter(fyers_provider=RealAuthFyersProvider(), provider_label="NSE")
    chain = await adapter.fetch_chain("NIFTY")
    assert chain.source == "FYERS_V3_OPTIONS_API"
    assert captured_auth_headers == ["TESTAPP-100:live-fyers-access-token-1234567890"]
