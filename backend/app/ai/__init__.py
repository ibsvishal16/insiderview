"""Insiderview Desktop Gemini AI Assistant (API + Offline Normal Mode)."""

from app.ai.gemini_assistant import (
    DEFAULT_GEMINI_MODEL,
    SUPPORTED_GEMINI_MODELS,
    build_normal_mode_reply,
    chat_with_gemini_assistant,
    extract_python_code_block,
    mask_api_key,
)

__all__ = [
    "DEFAULT_GEMINI_MODEL",
    "SUPPORTED_GEMINI_MODELS",
    "build_normal_mode_reply",
    "chat_with_gemini_assistant",
    "extract_python_code_block",
    "mask_api_key",
]
