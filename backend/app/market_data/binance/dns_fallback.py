"""DNS Fallback Resolver for Binance Endpoints.

Resolves Binance domains via DNS-over-HTTPS (Google / Cloudflare DoH) when local ISP
DNS (e.g. Indian ISPs such as Jio/Airtel) hijacks `*.binance.com` to ISP block IPs
(e.g., `49.44.79.236`, `127.0.0.1`).
"""

from __future__ import annotations

import json
import socket
import threading
import time
from typing import Any
import urllib.request

from app.diagnostics import log_event

KNOWN_ISP_BLOCK_IPS = {
    "49.44.79.236",
    "2405:200:1607:2820:41::36",
    "127.0.0.1",
    "0.0.0.0",
}

_ORIGINAL_GETADDRINFO = socket.getaddrinfo
_DNS_CACHE: dict[str, tuple[list[str], float]] = {}
_DNS_CACHE_LOCK = threading.Lock()
_CACHE_TTL_SEC = 300.0  # 5 minutes
_IS_INSTALLED = False


def _resolve_port_num(port: Any) -> int:
    if isinstance(port, int):
        return port
    if isinstance(port, str):
        p = port.strip().lower()
        if p.isdigit():
            return int(p)
        if p == "https" or p == "wss":
            return 443
        if p == "http" or p == "ws":
            return 80
    return 0


def _resolve_doh(host: str) -> list[str]:
    """Resolve A record for `host` using Google or Cloudflare DNS-over-HTTPS."""
    # 1. Try Google DoH
    try:
        url = f"https://dns.google/resolve?name={host}&type=A"
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "Insiderview-Desktop/1.0", "Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            answers = data.get("Answer", [])
            ips = [
                str(a["data"]).strip()
                for a in answers
                if a.get("type") == 1 and str(a.get("data", "")).strip() not in KNOWN_ISP_BLOCK_IPS
            ]
            if ips:
                return ips
    except Exception as exc:
        log_event("doh_google_fail", f"Google DoH failed for {host}: {exc}", level=20)

    # 2. Try Cloudflare DoH
    try:
        url = f"https://1.1.1.1/dns-query?name={host}&type=A"
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "Insiderview-Desktop/1.0", "Accept": "application/dns-json"},
        )
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            answers = data.get("Answer", [])
            ips = [
                str(a["data"]).strip()
                for a in answers
                if a.get("type") == 1 and str(a.get("data", "")).strip() not in KNOWN_ISP_BLOCK_IPS
            ]
            if ips:
                return ips
    except Exception as exc:
        log_event("doh_cloudflare_fail", f"Cloudflare DoH failed for {host}: {exc}", level=20)

    return []


def _patched_getaddrinfo(host: Any, port: Any, *args: Any, **kwargs: Any) -> Any:
    host_str = host.decode("utf-8") if isinstance(host, bytes) else (str(host) if host else "")

    if host_str and ("binance.com" in host_str or "binancefuture.com" in host_str):
        now = time.time()
        with _DNS_CACHE_LOCK:
            cached = _DNS_CACHE.get(host_str)
        if cached and (now - cached[1]) < _CACHE_TTL_SEC:
            ips = cached[0]
            if ips:
                target_port = _resolve_port_num(port)
                return [
                    (socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, target_port))
                    for ip in ips
                ]

        # Check what system DNS returns first
        use_doh = False
        hijacked_res = False
        try:
            res = _ORIGINAL_GETADDRINFO(host, port, *args, **kwargs)
            # Inspect resolved IPs
            for entry in res:
                sockaddr = entry[4] if len(entry) > 4 else None
                if sockaddr and isinstance(sockaddr, tuple) and len(sockaddr) > 0:
                    ip_str = str(sockaddr[0])
                    if ip_str in KNOWN_ISP_BLOCK_IPS:
                        use_doh = True
                        hijacked_res = True
                        break
            if not use_doh:
                return res
        except socket.gaierror:
            use_doh = True

        if use_doh:
            ips = _resolve_doh(host_str)
            if ips:
                with _DNS_CACHE_LOCK:
                    _DNS_CACHE[host_str] = (ips, now)
                log_event(
                    "binance_doh_bypass",
                    f"ISP DNS block detected for {host_str}; bypassed via DoH to {ips[0]}",
                )
                target_port = _resolve_port_num(port)
                return [
                    (socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, target_port))
                    for ip in ips
                ]
            if hijacked_res:
                raise socket.gaierror(socket.EAI_AGAIN, f"ISP DNS hijack blocked for {host_str} and DoH failed")

    return _ORIGINAL_GETADDRINFO(host, port, *args, **kwargs)


def install_binance_dns_fallback() -> None:
    """Install transparent DoH resolver hook for Binance domains if not already installed."""
    global _IS_INSTALLED
    if not _IS_INSTALLED:
        socket.getaddrinfo = _patched_getaddrinfo
        _IS_INSTALLED = True
        log_event("binance_dns_fallback_installed", "Installed transparent DNS fallback for Binance")
