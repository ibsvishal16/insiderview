"""Unit tests for FYERS API v3 automated TOTP authentication and service credential handling."""

from __future__ import annotations

import base64
import hashlib
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
import pyotp
import pytest

from app.db import DatabaseManager
from app.market_data import MarketDataService
from app.market_data.fyers.auth import (
    FyersAuthManager,
    URL_GENERATE_TOKEN,
    URL_SEND_LOGIN_OTP,
    URL_TOKEN_VALIDATE,
    URL_VERIFY_PIN,
    URL_VERIFY_TOTP,
)
from app.market_data.fyers.config import FyersConfig


def _b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


@pytest.mark.asyncio
async def test_fyers_auth_v3_full_5_step_login_success() -> None:
    """Verify full 5-step Vagator v2 + API v3 token + validate-authcode login flow."""
    raw_totp_key = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
    spaced_totp_key = " jbsw y3dp ehpk 3pxp jbsw y3dp ehpk 3pxp "
    cfg = FyersConfig(
        enabled=True,
        app_id="SYNTHAPP9-100",
        secret_key="SYNTHETIC_APP_SECRET",
        fyers_id="SYN0001",
        pin="4321",
        totp_key=spaced_totp_key,
    )
    auth = FyersAuthManager(cfg)

    calls: list[tuple[str, dict, dict]] = []

    async def fake_post(self, url: str, *, json: dict | None = None, headers: dict | None = None, **kwargs):  # type: ignore[no-untyped-def]
        req_headers = dict(headers or {})
        req_json = dict(json or {})
        calls.append((str(url), req_json, req_headers))

        if url == URL_SEND_LOGIN_OTP:
            assert req_json == {"fy_id": _b64("SYN0001"), "app_id": "2"}
            return httpx.Response(200, json={"s": "ok", "code": 200, "request_key": "RK_STEP_1"})

        if url == URL_VERIFY_TOTP:
            assert req_json["request_key"] == "RK_STEP_1"
            assert pyotp.TOTP(raw_totp_key).verify(req_json["otp"], valid_window=1)
            # Top-level request_key (matching live FYERS Vagator v2 response)
            return httpx.Response(200, json={"s": "ok", "code": 200, "request_key": "RK_STEP_2"})

        if url == URL_VERIFY_PIN:
            assert req_json == {
                "request_key": "RK_STEP_2",
                "identity_type": "pin",
                "identifier": _b64("4321"),
            }
            return httpx.Response(
                200,
                json={"s": "ok", "code": 200, "data": {"access_token": "INTERMEDIATE_BEARER_TOKEN"}},
            )

        if url == URL_GENERATE_TOKEN:
            assert req_headers.get("Authorization") == "Bearer INTERMEDIATE_BEARER_TOKEN"
            assert req_json == {
                "fyers_id": "SYN0001",
                "app_id": "SYNTHAPP9",
                "redirect_uri": cfg.redirect_uri,
                "appType": "100",
                "code_challenge": "",
                "state": "sample_state",
                "scope": "",
                "nonce": "",
                "response_type": "code",
                "create_cookie": True,
            }
            return httpx.Response(
                308,
                json={
                    "s": "ok",
                    "code": 308,
                    "message": "",
                    "Url": f"{cfg.redirect_uri}?s=ok&auth_code=AUTH_CODE_XYZ&state=sample_state",
                },
            )

        if url == URL_TOKEN_VALIDATE:
            expected_hash = hashlib.sha256(b"SYNTHAPP9-100:SYNTHETIC_APP_SECRET").hexdigest()
            assert req_json == {
                "grant_type": "authorization_code",
                "appIdHash": expected_hash,
                "code": "AUTH_CODE_XYZ",
            }
            return httpx.Response(
                200,
                json={"s": "ok", "code": 200, "access_token": "FINAL_FYERS_JWT_TOKEN"},
            )

        raise AssertionError(f"Unexpected FYERS URL called: {url}")

    with patch.object(httpx.AsyncClient, "post", new=fake_post):
        ok, token, err = await auth.login()

    assert ok is True
    assert token == "FINAL_FYERS_JWT_TOKEN"
    assert err is None
    assert cfg.access_token == "FINAL_FYERS_JWT_TOKEN"
    assert cfg.token_expires_at is not None
    assert [u for u, _, _ in calls] == [
        URL_SEND_LOGIN_OTP,
        URL_VERIFY_TOTP,
        URL_VERIFY_PIN,
        URL_GENERATE_TOKEN,
        URL_TOKEN_VALIDATE,
    ]


@pytest.mark.asyncio
async def test_fyers_auth_supports_nested_step2_request_key_and_location_redirect() -> None:
    """Verify fallback support for nested data.request_key and 302 Location auth_code."""
    cfg = FyersConfig(
        enabled=True,
        app_id="SYNTHAPP9-100",
        secret_key="SYNTHETIC_SECRET",
        fyers_id="SYN0002",
        pin="9876",
        totp_key="JBSWY3DPEHPK3PXP",
    )
    auth = FyersAuthManager(cfg)

    async def fake_post(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
        if url == URL_SEND_LOGIN_OTP:
            return httpx.Response(200, json={"s": "ok", "data": {"request_key": "RK_NESTED_1"}})
        if url == URL_VERIFY_TOTP:
            return httpx.Response(200, json={"s": "ok", "data": {"request_key": "RK_NESTED_2"}})
        if url == URL_VERIFY_PIN:
            assert kwargs["json"]["request_key"] == "RK_NESTED_2"
            assert kwargs["json"]["identifier"] == _b64("9876")
            return httpx.Response(200, json={"s": "ok", "data": {"access_token": "BEARER_2"}})
        if url == URL_GENERATE_TOKEN:
            return httpx.Response(
                302,
                headers={"Location": f"{cfg.redirect_uri}?auth_code=LOC_AUTH_999&state=sample_state"},
            )
        if url == URL_TOKEN_VALIDATE:
            assert kwargs["json"]["code"] == "LOC_AUTH_999"
            return httpx.Response(200, json={"s": "ok", "access_token": "FINAL_LOC_TOKEN"})
        raise AssertionError(f"Unexpected URL: {url}")

    with patch.object(httpx.AsyncClient, "post", new=fake_post):
        ok, token, err = await auth.login()

    assert ok is True
    assert token == "FINAL_LOC_TOKEN"
    assert err is None


@pytest.mark.asyncio
async def test_fyers_auth_surfaces_http_400_message_body() -> None:
    """HTTP 400 error responses must include the detailed FYERS JSON message."""
    cfg = FyersConfig(
        enabled=True,
        app_id="SYNTHAPP9-100",
        secret_key="SYNTHETIC_SECRET",
        fyers_id="SYN0003",
        pin="0000",
        totp_key="JBSWY3DPEHPK3PXP",
    )
    auth = FyersAuthManager(cfg)

    async def fake_post(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
        if url == URL_SEND_LOGIN_OTP:
            return httpx.Response(200, json={"s": "ok", "request_key": "RK1"})
        if url == URL_VERIFY_TOTP:
            return httpx.Response(200, json={"s": "ok", "request_key": "RK2"})
        if url == URL_VERIFY_PIN:
            return httpx.Response(400, json={"s": "error", "code": -1018, "message": "Invalid PIN"})
        raise AssertionError(f"Unexpected URL: {url}")

    with patch.object(httpx.AsyncClient, "post", new=fake_post):
        ok, token, err = await auth.login()

    assert ok is False
    assert token is None
    assert err == "FYERS PIN verification failed: Invalid PIN (HTTP 400)"


@pytest.mark.asyncio
async def test_fyers_auth_rejects_malformed_totp_key_cleanly() -> None:
    """Malformed non-Base32 TOTP keys return a clear validation message."""
    cfg = FyersConfig(
        enabled=True,
        app_id="SYNTHAPP9-100",
        secret_key="SYNTHETIC_SECRET",
        fyers_id="SYN0004",
        pin="1234",
        totp_key="!!!INVALID!!!",
    )
    auth = FyersAuthManager(cfg)

    async def fake_post(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
        if url == URL_SEND_LOGIN_OTP:
            return httpx.Response(200, json={"s": "ok", "request_key": "RK1"})
        raise AssertionError(f"Should not post {url} on invalid TOTP key")

    with patch.object(httpx.AsyncClient, "post", new=fake_post):
        ok, token, err = await auth.login()

    assert ok is False
    assert token is None
    assert err is not None and "Invalid TOTP 2FA Key" in err


@pytest.mark.asyncio
async def test_fyers_service_ignores_masked_fields_and_preserves_verified_token(tmp_path: Path) -> None:
    """Masked UI placeholders fall back to saved secrets and verified session tokens are not wiped on save."""
    db = DatabaseManager(tmp_path / "fyers-service.sqlite3")
    await db.initialize()
    try:
        service = MarketDataService()
        await service.configure_fyers(
            db=db,
            app_id="SYNTHAPP9-100",
            fyers_id="SYN0005",
            enabled=False,
        )
        await service.set_fyers_runtime_credentials(
            secret_key="REAL_SECRET",
            pin="2580",
            totp_key="JBSWY3DPEHPK3PXP",
            access_token=None,
        )

        observed_configs: list[FyersConfig] = []

        async def fake_login(self: FyersAuthManager, **kwargs):  # type: ignore[override]
            observed_configs.append(FyersConfig(**self._config.__dict__))
            self._config.access_token = "VERIFIED_TOKEN_1234567890"
            self._config.token_expires_at = "2099-01-01T00:00:00+00:00"
            return True, self._config.access_token, None

        with patch.object(FyersAuthManager, "login", new=fake_login), patch.object(
            service.fyers_provider,
            "start",
            new=AsyncMock(),
        ):
            test_res = await service.test_fyers_connection(
                payload={
                    "appId": "SYNTHAPP9-100",
                    "fyersId": "SYN0005",
                    "secretKey": "***",
                    "pin": "****",
                    "totpKey": "***",
                }
            )
            assert test_res["success"] is True
            assert len(observed_configs) == 1
            assert observed_configs[0].secret_key == "REAL_SECRET"
            assert observed_configs[0].pin == "2580"
            assert observed_configs[0].totp_key == "JBSWY3DPEHPK3PXP"

            with patch.object(service.fyers_provider, "start", new=AsyncMock()):
                view = await service.configure_fyers(
                    db=db,
                    app_id="SYNTHAPP9-100",
                    fyers_id="SYN0005",
                    enabled=True,
                )
                assert view["hasSession"] is True
                # Should reuse verified token without triggering a second duplicate login
                assert len(observed_configs) == 1

                await service.set_fyers_runtime_credentials(
                    secret_key="REAL_SECRET",
                    pin="2580",
                    totp_key="JBSWY3DPEHPK3PXP",
                    access_token="",
                )
                assert service.fyers_provider.config.access_token == "VERIFIED_TOKEN_1234567890"

                # Changing credentials clears stale cached token
                await service.set_fyers_runtime_credentials(
                    secret_key="NEW_SECRET",
                    pin="2580",
                    totp_key="JBSWY3DPEHPK3PXP",
                    access_token="",
                )
                assert service.fyers_provider.config.access_token is None
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_fyers_hsm_binary_frames_and_datafeed_unpack() -> None:
    """Verify FYERS HSM binary auth, snapshot (83), and update (85) frame encoding/decoding."""
    import struct
    from app.market_data.fyers.live import (
        FYERS_INT32_SENTINEL,
        FyersLiveFeed,
        build_ack_frame,
        build_auth_frame,
        build_full_mode_frame,
        build_scrip_frame,
        parse_custom_message,
    )
    from app.market_data.fyers.symbols import DATA_VAL, normalize_fyers_symbol

    assert normalize_fyers_symbol("BAJFINANCE") == "NSE:BAJFINANCE-EQ"
    assert normalize_fyers_symbol("SENSEX") == "BSE:SENSEX-INDEX"
    assert normalize_fyers_symbol("NIFTY 50", "NSE:NIFTY50-INDEX") == "NSE:NIFTY50-INDEX"

    auth_frame = build_auth_frame("SYNTHAPP9-100:jwt.payload.sig")
    _, req_type, field_cnt = struct.unpack("!HBB", auth_frame[:4])
    assert req_type == 1
    assert field_cnt == 4

    mode_frame = build_full_mode_frame(11)
    assert mode_frame[2] == 12
    assert mode_frame[-1] == 70

    sub_frame = build_scrip_frame(["sf|nse_cm|317"], req_type=4, auth_token_len=32)
    assert sub_frame[2] == 4
    assert build_ack_frame(42)[2] == 3

    # Build a synthetic custom error frame (resp_type = 51)
    msg_bytes = b"Invalid token"
    custom_body = (
        bytes([1]) + struct.pack("!Hi", 4, 11001)
        + bytes([2]) + struct.pack("!H", len(msg_bytes)) + msg_bytes
        + bytes([3]) + struct.pack("!HB", 1, 1)
    )
    custom_frame = struct.pack("!HBB", 2 + len(custom_body), 51, 3) + custom_body
    parsed_custom = parse_custom_message(custom_frame)
    assert parsed_custom == {"code": 11001, "message": "Invalid token", "ref_type": 1}

    # Build synthetic HSM auth OK frame and snapshot/update data frames
    cfg = FyersConfig(
        enabled=True,
        app_id="SYNTHAPP9-100",
        secret_key="SYNTHETIC_SECRET",
        fyers_id="SYN0006",
        pin="1234",
        totp_key="JBSWY3DPEHPK3PXP",
        access_token="header.payload.signature",
    )
    received_ticks: list[dict] = []
    received_states: list[tuple[str, str | None]] = []

    live = FyersLiveFeed(
        FyersAuthManager(cfg),
        on_tick_callback=lambda tick: received_ticks.append(tick),
        on_state_change_callback=lambda st, err: received_states.append((st, err)),
    )
    live._hsm_to_fyers["sf|nse_cm|317"] = "NSE:BAJFINANCE-EQ"
    live._fyers_to_hsm["NSE:BAJFINANCE-EQ"] = "sf|nse_cm|317"

    # Auth resp type 1 with "K" and ack_count = 5
    auth_resp = (
        bytes([0, 0, 1, 2])
        + bytes([1]) + struct.pack("!H", 1) + b"K"
        + bytes([2]) + struct.pack("!HI", 4, 5)
    )
    await live._process_binary_message(auth_resp, "header.payload.signature")
    assert live._authenticated is True
    assert live._ack_count == 5
    assert received_states[-1] == ("CONNECTED", None)

    # Snapshot frame (resp_type=6, pkt_type=83) for NSE:BAJFINANCE-EQ (ltp=7025.50 -> 702550 with precision=2)
    topic_b = b"sf|nse_cm|317"
    snap_fields = []
    for name in DATA_VAL[:21]:
        if name == "ltp":
            snap_fields.append(702550)
        elif name == "vol_traded_today":
            snap_fields.append(125000)
        elif name == "exch_feed_time":
            snap_fields.append(1795700000)
        elif name == "bid_price":
            snap_fields.append(702500)
        elif name == "ask_price":
            snap_fields.append(702600)
        elif name == "prev_close_price":
            snap_fields.append(699000)
        else:
            snap_fields.append(FYERS_INT32_SENTINEL)

    pkt_83 = bytearray()
    pkt_83.append(83)
    pkt_83.extend(struct.pack("H", 7))
    pkt_83.append(len(topic_b))
    pkt_83.extend(topic_b)
    pkt_83.append(len(snap_fields))
    for v in snap_fields:
        pkt_83.extend(struct.pack(">i", v))
    pkt_83.extend(bytes([0, 0]))
    pkt_83.extend(struct.pack(">H", 1))
    pkt_83.append(2)  # precision = 2
    for s in (b"NSE", b"317", b"BAJFINANCE"):
        pkt_83.append(len(s))
        pkt_83.extend(s)

    snap_frame = struct.pack("!HBIH", 0, 6, 1, 1) + bytes(pkt_83)
    await live._process_binary_message(snap_frame, "header.payload.signature")
    assert len(received_ticks) == 1
    assert received_ticks[0]["symbol"] == "NSE:BAJFINANCE-EQ"
    assert received_ticks[0]["price"] == 7025.50
    assert received_ticks[0]["bid"] == 7025.00
    assert received_ticks[0]["ask"] == 7026.00
    assert received_ticks[0]["timestamp_ms"] == 1795700000 * 1000

    # Full update frame (pkt_type=85) updating LTP to 7031.25
    pkt_85 = bytearray([85])
    pkt_85.extend(struct.pack("H", 7))
    pkt_85.append(2)
    pkt_85.extend(struct.pack(">ii", 703125, 125400))
    upd_frame = struct.pack("!HBIH", 0, 6, 2, 1) + bytes(pkt_85)
    await live._process_binary_message(upd_frame, "header.payload.signature")
    assert len(received_ticks) == 2
    assert received_ticks[1]["price"] == 7031.25
    assert received_ticks[1]["vol_traded_today"] == 125400.0


@pytest.mark.asyncio
async def test_market_data_service_fyers_subscribe_tick_and_unsubscribe(tmp_path: Path) -> None:
    """Verify MarketDataService supports live subscription, tick aggregation, and unsubscribe for FYERS."""
    from app.market_data import BoundedMarketCache

    db = DatabaseManager(tmp_path / "fyers-live-service.sqlite3")
    await db.initialize()
    cache = BoundedMarketCache()
    broadcasts: list[tuple[str, dict]] = []

    class _FakeWsManager:
        async def broadcast(self, event_type: str, payload: dict) -> None:
            broadcasts.append((event_type, payload))

    try:
        await db.sync_fyers_catalog()
        service = MarketDataService()
        service.bind_runtime(db=db, cache=cache, ws_manager=_FakeWsManager())
        service.fyers_provider.update_config(
            FyersConfig(
                enabled=True,
                app_id="SYNTHAPP9-100",
                secret_key="SYNTHETIC_SECRET",
                fyers_id="SYN0007",
                pin="1234",
                totp_key="JBSWY3DPEHPK3PXP",
                access_token="synthetic.jwt.token",
            )
        )

        with patch.object(
            service.fyers_provider.live_feed,
            "subscribe",
            new=AsyncMock(return_value="NSE:BAJFINANCE-EQ"),
        ) as mock_sub, patch.object(
            service.fyers_provider.live_feed,
            "unsubscribe",
            new=AsyncMock(),
        ) as mock_unsub:
            sub_res = await service.subscribe_live_series(
                db=db,
                cache=cache,
                identifier="FYERS:STOCK:BAJFINANCE",
                timeframe="30m",
                exclusive_view=True,
                auto_backfill=False,
            )
            assert sub_res["status"] == "SUBSCRIBED"
            assert sub_res["channelName"] == "NSE:BAJFINANCE-EQ"
            assert sub_res["streamState"] in ("CONNECTING", "CONNECTED")
            assert "fyers" in sub_res["streamStatus"]
            mock_sub.assert_awaited_once_with("NSE:BAJFINANCE-EQ")

            await service._on_fyers_tick(
                {
                    "provider": "FYERS",
                    "symbol": "NSE:BAJFINANCE-EQ",
                    "price": 7105.25,
                    "bid": 7105.0,
                    "ask": 7105.5,
                    "quantity": 15.0,
                    "vol_traded_today": 1000.0,
                    "timestamp_ms": 1795701605000,
                }
            )
            assert any(ev == "live_quote_update" and pl["instrumentId"] == "FYERS:STOCK:BAJFINANCE" for ev, pl in broadcasts)
            candle_events = [pl for ev, pl in broadcasts if ev == "live_candle_update" and pl["instrumentId"] == "FYERS:STOCK:BAJFINANCE"]
            assert len(candle_events) == 1
            assert candle_events[0]["candle"]["close"] == 7105.25
            assert candle_events[0]["timeframe"] == "30m"

            unsub_res = await service.unsubscribe_live_series("FYERS:STOCK:BAJFINANCE")
            assert unsub_res["status"] == "UNSUBSCRIBED"
            mock_unsub.assert_awaited_once()
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_fyers_auth_http_429_enforces_cooldown_and_direct_token_override() -> None:
    """HTTP 429 sets cooldown blocking repeated OTP hits, while direct accessToken override bypasses OTP."""
    from app.market_data.fyers.auth import _GLOBAL_RATE_LIMIT_UNTIL

    _GLOBAL_RATE_LIMIT_UNTIL.clear()
    cfg = FyersConfig(
        enabled=True,
        app_id="SYNTHAPP9-100",
        secret_key="SYNTHETIC_SECRET",
        fyers_id="SYN_RATELIMIT",
        pin="1234",
        totp_key="JBSWY3DPEHPK3PXP",
    )
    auth = FyersAuthManager(cfg)
    post_count = 0

    async def fake_post_429(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
        nonlocal post_count
        post_count += 1
        return httpx.Response(
            429,
            headers={"Retry-After": "120"},
            json={"s": "error", "message": "Rate limit exceeded"},
        )

    with patch.object(httpx.AsyncClient, "post", new=fake_post_429):
        ok1, tok1, err1 = await auth.login()
        ok2, tok2, err2 = await auth.get_valid_token()

    assert ok1 is False and tok1 is None
    assert err1 is not None and "cooldown" in err1.lower()
    assert ok2 is False and tok2 is None
    assert err2 is not None and "wait" in err2.lower()
    # Critical: second call during cooldown must NOT hit FYERS API again
    assert post_count == 1
    assert auth.cooldown_remaining_seconds() > 0

    # Explicit Direct Access Token manual override works even while TOTP key & OTP cooldown exist
    cfg.access_token = "direct_manual_access_token_1234567890"
    ok3, tok3, err3 = await auth.login(prefer_direct_token=True)
    assert ok3 is True
    assert tok3 == "direct_manual_access_token_1234567890"
    assert err3 is None
    assert post_count == 1
    _GLOBAL_RATE_LIMIT_UNTIL.clear()


@pytest.mark.asyncio
async def test_fyers_service_runtime_session_and_reuse_avoids_duplicate_otp(tmp_path: Path) -> None:
    """Verify valid in-memory FYERS session is exposed only to runtime-session and reused without OTP spam."""
    db = DatabaseManager(tmp_path / "fyers-session-reuse.sqlite3")
    await db.initialize()
    try:
        service = MarketDataService()
        await service.configure_fyers(
            db=db,
            app_id="SYNTHAPP9-100",
            fyers_id="SYN0008",
            enabled=False,
        )
        await service.set_fyers_runtime_credentials(
            secret_key="REAL_SECRET",
            pin="2580",
            totp_key="JBSWY3DPEHPK3PXP",
            access_token="cached.daily.jwt.token_1234567890",
        )
        session = service.get_fyers_runtime_session()
        assert session["hasSession"] is True
        assert session["accessToken"] == "cached.daily.jwt.token_1234567890"

        with patch.object(
            service.fyers_provider,
            "start",
            new=AsyncMock(),
        ):
            # Re-testing with same saved credentials and valid cached token should NOT fire Vagator OTP HTTP requests
            with patch.object(
                httpx.AsyncClient,
                "post",
                side_effect=AssertionError("Should reuse valid cached session without hitting Vagator OTP"),
            ):
                res = await service.test_fyers_connection(
                    payload={
                        "appId": "SYNTHAPP9-100",
                        "fyersId": "SYN0008",
                        "secretKey": "***",
                        "pin": "****",
                        "totpKey": "***",
                    }
                )
                assert res["success"] is True
                assert res["authenticated"] is True
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_fyers_cooldown_persists_across_restart_and_live_loop_stops_auto_otp_spam(
    tmp_path: Path,
) -> None:
    """HTTP 429 cooldown must persist in SQLite across restarts, and background live loop must not hammer Step 1."""
    import asyncio
    from app.market_data.fyers.auth import _GLOBAL_RATE_LIMIT_UNTIL
    from app.market_data.fyers.live import FyersLiveFeed

    _GLOBAL_RATE_LIMIT_UNTIL.clear()
    db = DatabaseManager(tmp_path / "fyers-cooldown-persist.sqlite3")
    await db.initialize()
    try:
        svc1 = MarketDataService()
        await svc1.configure_fyers(
            db=db,
            app_id="SYNTHAPP9-100",
            fyers_id="SYN_COOLDOWN",
            enabled=False,
        )
        await svc1.set_fyers_runtime_credentials(
            secret_key="REAL_SECRET",
            pin="2580",
            totp_key="JBSWY3DPEHPK3PXP",
            access_token=None,
        )

        otp_hits = 0

        async def fake_429_post(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
            nonlocal otp_hits
            otp_hits += 1
            return httpx.Response(
                429,
                headers={"Retry-After": "420"},
                json={"s": "error", "message": "Rate limit exceeded"},
            )

        with patch.object(httpx.AsyncClient, "post", new=fake_429_post):
            # Trigger initial 429 cooldown during explicit Test & Verify
            res1 = await svc1.test_fyers_connection()
            assert res1["success"] is False
            assert otp_hits == 1

            # Also configure_fyers with enabled=True persists cooldown and sees remaining seconds
            await svc1.configure_fyers(
                db=db,
                app_id="SYNTHAPP9-100",
                fyers_id="SYN_COOLDOWN",
                enabled=True,
            )
            assert otp_hits == 1

            # Simulate full app/backend restart (new MarketDataService, cleared global cache)
            _GLOBAL_RATE_LIMIT_UNTIL.clear()
            svc2 = MarketDataService()
            await svc2.load_saved_fyers_config(db)
            await svc2.set_fyers_runtime_credentials(
                secret_key="REAL_SECRET",
                pin="2580",
                totp_key="JBSWY3DPEHPK3PXP",
                access_token=None,
            )
            view = svc2.get_fyers_config_view()
            assert view["cooldownRemainingSec"] > 0
            assert view["lastError"] and "wait" in view["lastError"].lower()

            # Background live feed must NEVER auto-fire Step 1 OTP during startup or retry loop
            live = FyersLiveFeed(svc2.fyers_provider.auth_manager)
            live._subscribed_symbols.add("NSE:BAJFINANCE-EQ")
            await live.start()
            await asyncio.sleep(0.05)
            await live.stop()
            assert otp_hits == 1
    finally:
        _GLOBAL_RATE_LIMIT_UNTIL.clear()
        await db.close()


@pytest.mark.asyncio
async def test_fyers_ws_rejection_preserves_rest_token_and_manual_token_survives_app_id_fix(
    tmp_path: Path,
) -> None:
    """HSM WS auth reject must not clear REST token; direct token injected before config stays valid for candles."""
    import struct
    from app.market_data.fyers.live import FyersLiveFeed

    db = DatabaseManager(tmp_path / "fyers-manual-token.sqlite3")
    await db.initialize()
    try:
        service = MarketDataService()
        await service.configure_fyers(
            db=db,
            app_id="OLDAPP1-100",
            fyers_id="SYN_MANUAL",
            enabled=False,
        )
        # Simulate Electron saveFyersConfig ordering: runtime-credentials injects pasted Direct Access Token,
        # then /config updates edited app_id + enabled=True.
        await service.set_fyers_runtime_credentials(
            secret_key="REAL_SECRET",
            pin="2580",
            totp_key="JBSWY3DPEHPK3PXP",
            access_token="manual.direct.jwt_token_value_999",
        )
        with patch.object(service.fyers_provider, "start", new=AsyncMock()):
            view = await service.configure_fyers(
                db=db,
                app_id="NEWAPP2-100",
                fyers_id="SYN_MANUAL",
                enabled=True,
            )
        assert view["hasSession"] is True
        assert service.fyers_provider.config.access_token == "manual.direct.jwt_token_value_999"

        # WS auth failure must NOT clear access_token needed by historical /data/history
        live = service.fyers_provider.live_feed
        auth_reject = bytes([0, 0, 1, 1, 1]) + struct.pack("!H", 1) + b"E"
        await live._process_binary_message(auth_reject, "manual.direct.jwt_token_value_999")
        assert live._auth_auto_retry_paused is True
        assert service.fyers_provider.config.access_token == "manual.direct.jwt_token_value_999"

        # Historical candles still work cleanly with the preserved token
        async def fake_get(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
            return httpx.Response(
                200,
                json={
                    "s": "ok",
                    "candles": [[1795700000, 7000.0, 7050.0, 6990.0, 7040.0, 1500]],
                },
            )

        with patch.object(httpx.AsyncClient, "get", new=fake_get):
            candles = await service.fyers_provider.fetch_candles("BAJFINANCE", timeframe="15m")
            assert len(candles) == 1
            assert candles[0]["close"] == 7040.0
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_market_data_service_fyers_get_or_backfill(
    tmp_path: Path,
) -> None:
    """Verify full MarketDataService.get_or_backfill_candles works for FYERS (including startTimeMs/endTimeMs IST conversion)."""
    from app.market_data import BoundedMarketCache

    db = DatabaseManager(tmp_path / "fyers-backfill-e2e.sqlite3")
    await db.initialize()
    cache = BoundedMarketCache()
    try:
        await db.sync_fyers_catalog()
        service = MarketDataService()
        service.fyers_provider.update_config(
            FyersConfig(
                enabled=True,
                app_id="SYNTHAPP9-100",
                secret_key="SYNTHETIC_SECRET",
                fyers_id="SYN_BACKFILL",
                pin="1234",
                totp_key="JBSWY3DPEHPK3PXP",
                access_token="valid.jwt.token_for_backfill_12345",
            )
        )

        async def fake_get(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
            return httpx.Response(
                200,
                json={
                    "s": "ok",
                    "candles": [
                        [1795600000, 7010.0, 7025.0, 7000.0, 7020.0, 2100],
                        [1795600900, 7020.0, 7040.0, 7015.0, 7035.0, 3200],
                    ],
                },
            )

        with patch.object(httpx.AsyncClient, "get", new=fake_get):
            fyers_res = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:STOCK:BAJFINANCE",
                timeframe="15m",
                limit=100,
                start_time_ms=1795500000000,
                end_time_ms=1795700000000,
            )
        assert fyers_res.get("error") is None
        assert fyers_res["provider"] == "FYERS"
        assert fyers_res["count"] == 2
        assert fyers_res["candles"][-1]["close"] == 7035.0

        # Tail backfill once, then verify subsequent tail queries with limit=1000 serve locally without re-hitting /data/history
        with patch.object(httpx.AsyncClient, "get", new=fake_get):
            tail_fyers = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:STOCK:BAJFINANCE",
                timeframe="2h",
                limit=1000,
                auto_backfill=True,
            )
        assert tail_fyers["count"] == 2

        get_calls = 0

        async def fail_if_called_get(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
            nonlocal get_calls
            get_calls += 1
            return httpx.Response(500, json={"s": "error"})

        with patch.object(httpx.AsyncClient, "get", new=fail_if_called_get):
            cached_fyers = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:STOCK:BAJFINANCE",
                timeframe="2h",
                limit=1000,
                auto_backfill=True,
            )
        assert get_calls == 0
        assert cached_fyers["count"] == 2
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_fyers_history_http_429_enforces_cooldown_without_burning_quota() -> None:
    """When FYERS /data/history returns HTTP 429 daily limit, subsequent calls skip HTTP until cleared."""
    from app.market_data.fyers.candles import FyersHistoricalCandles
    from app.market_data.fyers.provider import FyersProvider

    cfg = FyersConfig(
        enabled=True,
        app_id="SYNTHAPP9-100",
        secret_key="SYNTHETIC_SECRET",
        fyers_id="SYN_429",
        pin="1234",
        totp_key="JBSWY3DPEHPK3PXP",
        access_token="valid.jwt.token_for_429_test",
    )
    provider = FyersProvider(cfg)
    http_calls = 0

    async def rate_limited_get(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
        nonlocal http_calls
        http_calls += 1
        return httpx.Response(
            429,
            json={
                "s": "error",
                "code": 429,
                "message": "Your app has reached the plan limit of 5,000 requests/day.",
            },
        )

    with patch.object(httpx.AsyncClient, "get", new=rate_limited_get):
        first = await provider.fetch_candles("BAJFINANCE", timeframe="2h")
        second = await provider.fetch_candles("BAJFINANCE", timeframe="1D")
        third = await provider.fetch_candles("RELIANCE", timeframe="15m")

    assert first == []
    assert second == []
    assert third == []
    assert http_calls == 1
    assert provider.last_candles_error and "5,000 requests/day" in provider.last_candles_error
    assert "cooldown" in provider.last_candles_error.lower()

    # Updating config resets history cooldown
    provider.update_config(cfg)

    async def ok_get(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
        return httpx.Response(
            200,
            json={"s": "ok", "candles": [[1795700000, 1090.0, 1100.0, 1085.0, 1097.85, 500]]},
        )

    with patch.object(httpx.AsyncClient, "get", new=ok_get):
        recovered = await provider.fetch_candles("BAJFINANCE", timeframe="2h")
    assert len(recovered) == 1
    assert recovered[0]["close"] == 1097.85


@pytest.mark.asyncio
async def test_fyers_catalog_contains_all_nse_equities_etfs_and_indices(tmp_path: Path) -> None:
    """Verify full bundled NSE CM master (~3,700+ symbols) syncs into SQLite under FYERS."""
    from app.market_data.fyers.catalog import (
        ALL_FYERS_INSTRUMENTS,
        parse_fyers_nse_cm_csv,
    )
    from app.market_data.fyers.symbols import normalize_fyers_symbol

    assert len(ALL_FYERS_INSTRUMENTS) > 3000
    syms = {inst["symbol"]: inst for inst in ALL_FYERS_INSTRUMENTS}
    for expected_sym in ("NIFTY 50", "BANKNIFTY", "RELIANCE", "TATASTEEL", "BEL", "HAL", "NIFTYBEES", "20MICRONS", "ETERNAL", "TMPV"):
        assert expected_sym in syms, f"Missing NSE symbol {expected_sym} in FYERS catalog"
    assert syms["TATASTEEL"]["providerSymbol"] == "NSE:TATASTEEL-EQ"
    assert syms["NIFTY 50"]["id"] == "FYERS:INDEX:NIFTY50"
    assert normalize_fyers_symbol("NIFTYBEES") == "NSE:NIFTYBEES-EQ"
    assert normalize_fyers_symbol("NIFTY 200") == "NSE:NIFTY200-INDEX"

    sample_csv = (
        "101000000016921,20 MICRONS LTD,0,1,0.01,INE144J01027,0915-1530:,2026-11-26,,NSE:20MICRONS-EQ,10,10,16921,20MICRONS,16921\n"
        "101000000026000,NIFTY 50,10,0,0.05,,0915-1530:,2026-11-26,,NSE:NIFTY50-INDEX,10,10,26000,NIFTY,26000\n"
    )
    parsed = parse_fyers_nse_cm_csv(sample_csv, index_names={"NSE:NIFTY50-INDEX": "Nifty 50"})
    assert len(parsed) == 2

    db = DatabaseManager(tmp_path / "fyers-full-nse.sqlite3")
    await db.initialize()
    try:
        res = await db.sync_fyers_catalog()
        assert res["stockCount"] > 3000
        assert res["indexCount"] >= 100

        tata = await db.list_instruments(provider="FYERS", search="TATASTEEL")
        assert any(i["symbol"] == "TATASTEEL" and i["providerSymbol"] == "NSE:TATASTEEL-EQ" for i in tata)
        be = await db.list_instruments(provider="FYERS", search="20MICRONS")
        assert any(i["symbol"] == "20MICRONS" for i in be)
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_fyers_catalog_includes_nse_fo_futures_options_search_and_market_hours(tmp_path: Path) -> None:
    """Verify NSE F&O Futures (~669 contracts) and 81k+ Option Strikes search, normalize, and chart cleanly."""
    from app.market_data import BoundedMarketCache
    from app.market_data.fyers.catalog import (
        ALL_FYERS_INSTRUMENTS,
        lookup_fyers_option_contract,
        parse_fyers_nse_fo_csv,
        search_fyers_option_contracts,
    )
    from app.market_data.fyers.symbols import normalize_fyers_symbol

    futures_items = [i for i in ALL_FYERS_INSTRUMENTS if i.get("productType") == "FUTURES"]
    assert len(futures_items) >= 600
    assert any(i["baseCurrency"] == "NIFTY" and i["providerSymbol"].endswith("FUT") for i in futures_items)
    assert normalize_fyers_symbol("NIFTY26DECFUT") == "NSE:NIFTY26DECFUT"
    assert normalize_fyers_symbol("BANKNIFTY26DEC69400CE") == "NSE:BANKNIFTY26DEC69400CE"
    assert normalize_fyers_symbol("NIFTY26D0125700CE") == "NSE:NIFTY26D0125700CE"

    # Parse sample live NSE_FO CSV line (17 columns)
    sample_fo = (
        "101126122960000,NIFTY 29 Dec 26 FUT,11,65,0.05,,0915-1530:,2026-12-29,1798539000,NSE:NIFTY26DECFUT,10,11,60000,NIFTY,60000,-1,XX\n"
        "101126120155000,NIFTY 01 Dec 26 25700 CE,14,65,0.05,,0915-1530:,2026-12-01,1796119800,NSE:NIFTY26D0125700CE,10,14,55000,NIFTY,55000,25700.0,CE\n"
    )
    parsed_futs, parsed_opts = parse_fyers_nse_fo_csv(sample_fo)
    assert len(parsed_futs) == 1 and parsed_futs[0][0] == "NSE:NIFTY26DECFUT"
    assert len(parsed_opts) == 1 and parsed_opts[0][0] == "NSE:NIFTY26D0125700CE"

    # Search bundled 81k+ NSE Option strikes fast multi-token
    opt_search = search_fyers_option_contracts(search="BANKNIFTY CE", limit=15)
    assert opt_search["totalCatalog"] > 50000
    assert opt_search["count"] > 0
    first_opt = opt_search["instruments"][0]
    assert first_opt["dataProvider"] == "FYERS"
    assert first_opt["productType"] == "OPTIONS"
    assert first_opt["optionTag"] == "CE"
    assert first_opt["providerSymbol"].startswith("NSE:BANKNIFTY")

    resolved_opt = lookup_fyers_option_contract(first_opt["id"])
    assert resolved_opt is not None and resolved_opt["providerSymbol"] == first_opt["providerSymbol"]

    db = DatabaseManager(tmp_path / "fyers-fo.sqlite3")
    await db.initialize()
    try:
        res = await db.sync_fyers_catalog()
        assert res["futuresCount"] >= 600
        db_futs = await db.list_instruments(provider="FYERS", product_type="FUTURES")
        assert len(db_futs) >= 600

        cache = BoundedMarketCache()
        service = MarketDataService()
        # Verify Option Strike history degrades cleanly without SQLite FK/CHECK errors when unconfigured
        opt_candles = await service.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier=first_opt["id"],
            timeframe="15m",
            limit=50,
        )
        assert opt_candles["provider"] == "FYERS"
        assert opt_candles["productType"] == "OPTIONS"
        assert opt_candles["count"] == 0

        # Verify mocked FYERS Option historical bars (genuine open_time_ms schema) & live subscription work cleanly
        async def fake_fetch_candles(**_kwargs: Any) -> list[dict[str, Any]]:
            return [
                {
                    "open_time_ms": 1795700000000,
                    "open": 135.0,
                    "high": 145.0,
                    "low": 132.0,
                    "close": 141.5,
                    "volume": 2450.0,
                }
            ]

        service.fyers_provider._config.enabled = True  # type: ignore[attr-defined]
        service.fyers_provider._config.app_id = "TESTAPP123-100"  # type: ignore[attr-defined]
        service.fyers_provider._config.access_token = "test.jwt.token"  # type: ignore[attr-defined]
        service.fyers_provider.fetch_candles = fake_fetch_candles  # type: ignore[assignment]
        real_opt = await service.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier=first_opt["id"],
            timeframe="5m",
            limit=50,
        )
        assert real_opt["count"] == 1
        assert real_opt["candles"][0]["close"] == 141.5

        async def fake_sub(sym: str, provider_symbol: str | None = None) -> dict[str, Any]:
            return {
                "status": "SUBSCRIBED",
                "channelName": provider_symbol or sym,
                "streamState": "CONNECTED",
            }

        service.fyers_provider.subscribe = fake_sub  # type: ignore[assignment]
        sub_res = await service.subscribe_live_series(
            db=db,
            cache=cache,
            identifier=first_opt["id"],
            timeframe="5m",
        )
        assert sub_res["productType"] == "OPTIONS"
        assert sub_res["channelName"] == first_opt["providerSymbol"]

        async def fake_unsub(sym: str, provider_symbol: str | None = None) -> None:
            return None

        service.fyers_provider.unsubscribe = fake_unsub  # type: ignore[assignment]
        unsub_res = await service.unsubscribe_live_series(first_opt["id"])
        assert unsub_res["status"] == "UNSUBSCRIBED"
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_fyers_cross_timeframe_sync_and_indian_session_close_freshness(tmp_path: Path) -> None:
    """Verify FYERS derives 3h/8h/12h/12M cleanly from 1h/1M (never 1m), syncs tails across TFs, and catches mid-session stale closes."""
    from datetime import datetime, timezone, timedelta
    from app.market_data import BoundedMarketCache
    from app.market_data.aggregator import is_indian_market_closed
    from app.market_data.fyers.candles import resolve_fyers_timeframe_capability

    # 1. Non-native FYERS timeframes map cleanly to native source resolutions (never falling back to '1')
    assert resolve_fyers_timeframe_capability("12h").resolution == "60"
    assert resolve_fyers_timeframe_capability("12h").source_timeframe == "1h"
    assert resolve_fyers_timeframe_capability("3h").resolution == "60"
    assert resolve_fyers_timeframe_capability("8h").resolution == "60"
    assert resolve_fyers_timeframe_capability("12M").resolution == "1M"
    assert resolve_fyers_timeframe_capability("12M").source_timeframe == "1M"
    assert resolve_fyers_timeframe_capability("45m").source_timeframe == "15m"

    # 2. Mid-session candle (15:14 IST) must NOT satisfy closed session (16:43 IST) for intraday timeframes
    ist = timezone(timedelta(hours=5, minutes=30))
    closed_now_ms = int(datetime(2026, 11, 27, 16, 43, tzinfo=ist).timestamp() * 1000)
    mid_session_1m_ms = int(datetime(2026, 11, 27, 15, 14, tzinfo=ist).timestamp() * 1000)
    final_session_1m_ms = int(datetime(2026, 11, 27, 15, 29, tzinfo=ist).timestamp() * 1000)
    assert is_indian_market_closed(closed_now_ms, mid_session_1m_ms, timeframe="1m") is False
    assert is_indian_market_closed(closed_now_ms, final_session_1m_ms, timeframe="1m") is True

    # 3. End-to-end 1h -> 12h aggregation + 1m tail reconciliation into 12h & 1D without redundant HTTP calls
    db = DatabaseManager(tmp_path / "fyers-tf-sync.sqlite3")
    await db.initialize()
    cache = BoundedMarketCache()
    try:
        await db.sync_fyers_catalog()
        service = MarketDataService()
        service.fyers_provider.update_config(
            FyersConfig(
                enabled=True,
                app_id="SYNTHAPP9-100",
                secret_key="SYNTHETIC_SECRET",
                fyers_id="SYN_TFSYNC",
                pin="1234",
                totp_key="JBSWY3DPEHPK3PXP",
                access_token="valid.jwt.token_for_tf_sync",
            )
        )

        # Build a realistic NSE session on 2026-11-27: 09:00..15:00 IST (03:30..09:30 UTC -> fits in 00:00..12:00 UTC 12h bucket)
        day_base = datetime(2026, 11, 27, 9, 15, tzinfo=ist)
        bars_1h = [
            [int((day_base + timedelta(hours=h)).timestamp()), 1370.0 + h, 1375.0 + h, 1369.0 + h, 1371.0 + h, 10000 + h * 500]
            for h in range(7)
        ]
        # 1m session tail at 15:29 IST pushing day's close to 1382.60 and high to 1384.00
        tail_1m = [
            [int(datetime(2026, 11, 27, 15, 29, tzinfo=ist).timestamp()), 1380.0, 1384.0, 1379.5, 1382.6, 45000]
        ]

        resolutions_requested: list[str] = []

        async def mock_history_get(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
            params = kwargs.get("params") or {}
            res = str(params.get("resolution") or "")
            resolutions_requested.append(res)
            if res == "60":
                return httpx.Response(200, json={"s": "ok", "candles": bars_1h})
            if res == "1":
                return httpx.Response(200, json={"s": "ok", "candles": tail_1m})
            if res == "1D":
                return httpx.Response(
                    200,
                    json={"s": "ok", "candles": [[int(day_base.timestamp()), 1370.0, 1379.0, 1369.0, 1376.0, 75000]]},
                )
            return httpx.Response(200, json={"s": "ok", "candles": []})

        with patch.object(httpx.AsyncClient, "get", new=mock_history_get):
            # Step A: Load 12h (must request resolution='60', NOT '1', and aggregate to 12h bucket)
            res_12h = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:STOCK:RELIANCE",
                timeframe="12h",
                limit=50,
                auto_backfill=True,
            )
            assert "60" in resolutions_requested
            assert "1" not in resolutions_requested
            assert res_12h["coverage"]["isAggregated"] is True
            assert res_12h["coverage"]["sourceTimeframe"] == "1h"
            assert res_12h["count"] == 1
            assert res_12h["candles"][0]["close"] == 1377.0

            # Step B: Fetch 1m tail up to 15:29 IST (close = 1382.60)
            res_1m = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:STOCK:RELIANCE",
                timeframe="1m",
                limit=100,
                auto_backfill=True,
            )
            assert res_1m["candles"][-1]["close"] == 1382.6

            # Step C: Re-read 12h & load 1D -> both automatically reconcile with fresher 1m session tail (close = 1382.60)
            res_12h_synced = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:STOCK:RELIANCE",
                timeframe="12h",
                limit=50,
                auto_backfill=True,
            )
            assert res_12h_synced["candles"][-1]["close"] == 1382.6
            assert res_12h_synced["candles"][-1]["high"] == 1384.0

            res_1d_synced = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:STOCK:RELIANCE",
                timeframe="1D",
                limit=50,
                auto_backfill=True,
            )
            assert res_1d_synced["candles"][-1]["close"] == 1382.6
            assert res_1d_synced["candles"][-1]["high"] == 1384.0
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_fyers_zoom_out_backward_pagination_backfills_older_history(tmp_path: Path) -> None:
    """Verify FYERS initial tail load sets hasMoreBefore=True and zoom-out (end_time_ms) backfills older history across native & aggregated TFs."""
    from datetime import datetime, timezone, timedelta
    from app.market_data import BoundedMarketCache

    ist = timezone(timedelta(hours=5, minutes=30))
    db = DatabaseManager(tmp_path / "fyers-zoomout.sqlite3")
    await db.initialize()
    cache = BoundedMarketCache()
    try:
        await db.sync_fyers_catalog()
        service = MarketDataService()
        service.fyers_provider.update_config(
            FyersConfig(
                enabled=True,
                app_id="SYNTHAPP9-100",
                secret_key="SYNTHETIC_SECRET",
                fyers_id="SYN_ZOOMOUT",
                pin="1234",
                totp_key="JBSWY3DPEHPK3PXP",
                access_token="valid.jwt.token_for_zoomout",
            )
        )

        # Build recent window (Nov 2026), older window (Jul 2026) of 1h candles (> 90d apart to exercise multi-chunk)
        anchor_recent = datetime(2026, 11, 10, 9, 15, tzinfo=ist)
        anchor_older = datetime(2026, 7, 15, 9, 15, tzinfo=ist)
        recent_1h = [
            [int((anchor_recent + timedelta(days=d, hours=h)).timestamp()), 25000.0 + d, 25050.0 + d, 24980.0 + d, 25020.0 + d, 5000]
            for d in range(10)
            for h in range(7)
        ]
        older_1h = [
            [int((anchor_older + timedelta(days=d, hours=h)).timestamp()), 23000.0 + d, 23050.0 + d, 22980.0 + d, 23020.0 + d, 4000]
            for d in range(10)
            for h in range(7)
        ]
        all_1h = older_1h + recent_1h

        async def mock_history_get(self, url: str, **kwargs):  # type: ignore[no-untyped-def]
            params = kwargs.get("params") or {}
            range_from = str(params.get("range_from") or "1970-01-01")
            range_to = str(params.get("range_to") or "2099-12-31")
            from_ts = int(datetime.strptime(range_from, "%Y-%m-%d").replace(tzinfo=ist).timestamp())
            to_ts = int((datetime.strptime(range_to, "%Y-%m-%d").replace(tzinfo=ist) + timedelta(days=1)).timestamp()) - 1
            matched = [bar for bar in all_1h if from_ts <= int(bar[0]) <= to_ts]
            return httpx.Response(200, json={"s": "ok", "candles": matched})

        with patch.object(httpx.AsyncClient, "get", new=mock_history_get):
            # 1. Initial load for NIFTY 50 · 8h (fewer candles than limit=350) must still advertise hasMoreBefore=True
            init_8h = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:INDEX:NIFTY50",
                timeframe="8h",
                limit=350,
                auto_backfill=True,
            )
            assert init_8h["count"] > 0
            assert init_8h["hasMoreBefore"] is True
            oldest_initial_ms = init_8h["candles"][0]["openTimeMs"]

            # 2. Tier-1 cache hit on tail must preserve hasMoreBefore=True
            cached_8h = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:INDEX:NIFTY50",
                timeframe="8h",
                limit=350,
                auto_backfill=True,
            )
            assert cached_8h["hasMoreBefore"] is True

            # 3. Zoom-out backward pagination (end_time_ms < oldest_initial_ms) must fetch & aggregate older 1h -> 8h bars
            page1_8h = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:INDEX:NIFTY50",
                timeframe="8h",
                limit=300,
                end_time_ms=oldest_initial_ms - 1,
                auto_backfill=True,
            )
            assert page1_8h["count"] > 0
            assert page1_8h["candles"][-1]["openTimeMs"] < oldest_initial_ms
            assert page1_8h["hasMoreBefore"] is True

            # 4. When zoom-out reaches empty listing boundary before older history, return hasMoreBefore=False cleanly
            oldest_page1_ms = int(datetime(2026, 6, 15, 0, 0, tzinfo=ist).timestamp() * 1000)
            exhausted_8h = await service.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="FYERS:INDEX:NIFTY50",
                timeframe="8h",
                limit=300,
                end_time_ms=oldest_page1_ms,
                auto_backfill=True,
            )
            assert exhausted_8h["count"] == 0
            assert exhausted_8h["hasMoreBefore"] is False
    finally:
        await db.close()
