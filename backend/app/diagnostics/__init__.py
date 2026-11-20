"""Structured JSON Logging & Diagnostics for Insiderview Backend."""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any


_SENSITIVE_FIELD_NAMES = {
    "access_token",
    "appsecret",
    "apikey",
    "apisecret",
    "authorization",
    "clientsecret",
    "pin",
    "password",
    "refreshtoken",
    "secret",
    "secretkey",
    "sessiontoken",
    "token",
    "totpkey",
}
_NORMALIZED_SENSITIVE_FIELD_NAMES = {
    re.sub(r"[^a-z0-9]", "", key) for key in _SENSITIVE_FIELD_NAMES
}
_INLINE_SECRET_RE = re.compile(
    r"(?i)[\"']?(api[_-]?key|api[_-]?secret|app[_-]?secret|client[_-]?secret|secret[_-]?key|secret|"
    r"access[_-]?token|refresh[_-]?token|session[_-]?token|totp[_-]?key|"
    r"password|pin|authorization|token)[\"']?\s*[:=]\s*(?:bearer\s+)?"
    r"(?:\"[^\"]*\"|'[^']*'|[^\s,;&]+)"
)
_AUTH_HEADER_SECRET_RE = re.compile(
    r"(?i)\bauthorization\b\s*[:=]\s*(?:bearer|basic)\s+[^\s,;&]+"
)
_BEARER_SECRET_RE = re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/-]+=*")
_QUERY_SECRET_RE = re.compile(
    r"(?i)([?&](?:access[_-]?token|api[_-]?key|api[_-]?secret|app[_-]?secret|"
    r"password|pin|refresh[_-]?token|session[_-]?token|token)=)[^&#\s]+"
)


def _redact_text(value: str) -> str:
    value = _AUTH_HEADER_SECRET_RE.sub("Authorization=[REDACTED]", value)
    value = _BEARER_SECRET_RE.sub("Bearer [REDACTED]", value)
    value = _INLINE_SECRET_RE.sub(lambda match: f"{match.group(1)}=[REDACTED]", value)
    return _QUERY_SECRET_RE.sub(r"\1[REDACTED]", value)


def _redact_details(value: Any, *, field_name: str = "") -> Any:
    normalized_name = re.sub(r"[^a-z0-9]", "", field_name.lower())
    if normalized_name in _NORMALIZED_SENSITIVE_FIELD_NAMES:
        return "[REDACTED]"
    if isinstance(value, dict):
        return {key: _redact_details(item, field_name=str(key)) for key, item in value.items()}
    if isinstance(value, list):
        return [_redact_details(item) for item in value]
    if isinstance(value, tuple):
        return [_redact_details(item) for item in value]
    if isinstance(value, str):
        return _redact_text(value)
    return value


class StructuredJsonFormatter(logging.Formatter):
    """Format log records as single-line structured JSON objects."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname,
            "component": "backend",
            "logger": record.name,
            "event": getattr(record, "event", record.funcName),
            "message": _redact_text(record.getMessage()),
        }
        details = getattr(record, "details", None)
        if details is not None:
            payload["details"] = _redact_details(details)
        if record.exc_info:
            payload["exception"] = _redact_text(self.formatException(record.exc_info))
        return json.dumps(payload, ensure_ascii=False)


def configure_logging(logs_dir: Path) -> logging.Logger:
    """Configure structured rotating file and console logging."""
    logs_dir.mkdir(parents=True, exist_ok=True)
    log_file = logs_dir / "backend.jsonl"

    logger = logging.getLogger("insiderview")
    logger.setLevel(logging.INFO)
    logger.propagate = False

    # Ensure RotatingFileHandler targets the active logs_dir
    for h in list(logger.handlers):
        if isinstance(h, RotatingFileHandler):
            logger.removeHandler(h)
            try:
                h.close()
            except Exception:
                pass

    file_handler = RotatingFileHandler(
        log_file,
        maxBytes=5 * 1024 * 1024,
        backupCount=5,
        encoding="utf-8",
    )
    file_handler.setFormatter(StructuredJsonFormatter())
    logger.addHandler(file_handler)

    if not any(
        isinstance(h, logging.StreamHandler) and not isinstance(h, RotatingFileHandler)
        for h in logger.handlers
    ):
        stream_handler = logging.StreamHandler()
        stream_handler.setFormatter(StructuredJsonFormatter())
        logger.addHandler(stream_handler)

    return logger


def get_logger() -> logging.Logger:
    return logging.getLogger("insiderview")


def log_event(
    event: str,
    message: str,
    *,
    level: int = logging.INFO,
    details: dict[str, Any] | None = None,
    exc_info: bool = False,
) -> None:
    """Emit a structured log event with explicit event code and optional metadata."""
    logger = get_logger()
    logger.log(
        level,
        message,
        extra={"event": event, "details": details or {}},
        exc_info=exc_info,
    )
