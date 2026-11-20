"""Live market data adapter for FYERS WebSocket V3.

Connects to wss://socket.fyers.in/data/v3 with authorization token
and streams real-time symbol ticks and Level-1 market depth.
"""

import asyncio
import json
import logging
from typing import Callable, List, Optional, Set
import websockets

from .auth import FyersAuthManager

logger = logging.getLogger(__name__)


class FyersLiveFeed:
    """Manages real-time WebSocket connection to FYERS data stream."""

    def __init__(self, auth_manager: FyersAuthManager, on_tick_callback: Optional[Callable[[dict], None]] = None):
        self._auth = auth_manager
        self._on_tick = on_tick_callback
        self._ws = None
        self._running = False
        self._subscribed_symbols: Set[str] = set()
        self._task: Optional[asyncio.Task] = None
        self._reconnect_delay = 3.0

    @property
    def is_connected(self) -> bool:
        return self._ws is not None and not self._ws.closed

    async def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._run_loop())

    async def stop(self) -> None:
        self._running = False
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

        if self._ws:
            try:
                await self._ws.close()
            except Exception:
                pass
            self._ws = None

    async def subscribe(self, symbol: str) -> None:
        self._subscribed_symbols.add(symbol)
        if self.is_connected and self._ws:
            await self._send_subscription([symbol])

    async def unsubscribe(self, symbol: str) -> None:
        self._subscribed_symbols.discard(symbol)

    async def _run_loop(self) -> None:
        while self._running:
            try:
                ok, token, err = await self._auth.get_valid_token()
                if not ok or not token:
                    await asyncio.sleep(self._reconnect_delay)
                    continue

                ws_url = "wss://socket.fyers.in/data/v3"
                auth_str = f"{self._auth.config.app_id}:{token}" if ":" not in token else token

                logger.info("Connecting to FYERS WebSocket stream...")
                async with websockets.connect(
                    ws_url,
                    ping_interval=20,
                    ping_timeout=10,
                ) as ws:
                    self._ws = ws
                    # Authenticate over socket
                    auth_msg = {
                        "T": "SUB_DATA",
                        "SUB_T": 1,
                        "token": auth_str,
                    }
                    await ws.send(json.dumps(auth_msg))
                    logger.info("FYERS WebSocket stream connected & authenticated.")

                    if self._subscribed_symbols:
                        await self._send_subscription(list(self._subscribed_symbols))

                    async for raw_msg in ws:
                        if not self._running:
                            break
                        self._process_message(raw_msg)

            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("FYERS WebSocket disconnected (%s), retrying in %.1fs...", exc, self._reconnect_delay)
            finally:
                self._ws = None

            if self._running:
                await asyncio.sleep(self._reconnect_delay)

    async def _send_subscription(self, symbols: List[str]) -> None:
        if not self._ws or not symbols:
            return
        # Normalize to FYERS symbols
        fyers_symbols = []
        for s in symbols:
            if not (s.startswith("NSE:") or s.startswith("BSE:")):
                if "NIFTY" in s or "SENSEX" in s or "BANK" in s:
                    fyers_symbols.append(f"NSE:{s.replace(' ', '')}-INDEX")
                else:
                    fyers_symbols.append(f"NSE:{s}-EQ")
            else:
                fyers_symbols.append(s)

        sub_msg = {
            "T": "SUB_DATA",
            "SUB_T": 1,
            "symbols": fyers_symbols,
        }
        try:
            await self._ws.send(json.dumps(sub_msg))
        except Exception as exc:
            logger.debug("FYERS subscription send failed: %s", exc)

    def _process_message(self, raw_msg: str) -> None:
        try:
            data = json.loads(raw_msg) if isinstance(raw_msg, str) else None
            if not isinstance(data, dict):
                return

            symbol = data.get("symbol")
            ltp = data.get("ltp")
            if symbol and ltp is not None:
                tick = {
                    "provider": "FYERS",
                    "symbol": symbol,
                    "price": float(ltp),
                    "quantity": float(data.get("last_traded_qty") or 1.0),
                    "timestamp": int(data.get("exch_feed_time") or (asyncio.get_event_loop().time() * 1000)),
                    "side": "BUY" if float(ltp) >= float(data.get("prev_close_price") or ltp) else "SELL",
                }
                if self._on_tick:
                    self._on_tick(tick)
        except Exception:
            pass
