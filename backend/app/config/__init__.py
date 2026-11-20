"""Configuration and Path Management."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any
from pydantic import Field
from pydantic_settings import BaseSettings


def get_default_appdata_dir() -> Path:
    """Return %APPDATA%\\InsiderviewDesktop on Windows."""
    appdata = os.environ.get("APPDATA")
    if appdata:
        return Path(appdata) / "InsiderviewDesktop"
    return Path.home() / "AppData" / "Roaming" / "InsiderviewDesktop"


class BackendSettings(BaseSettings):
    """Runtime settings for the Insiderview FastAPI sidecar."""

    app_name: str = "Insiderview Desktop Backend"
    app_version: str = "0.1.0"
    host: str = Field(default="127.0.0.1")
    port: int = Field(default=0)
    session_token: str = Field(default="")
    parent_pid: int | None = Field(default=None)
    app_data_dir: Path = Field(default_factory=get_default_appdata_dir)
    db_path_override: Path | None = Field(default=None)
    candle_retention_days: int = Field(default=90, ge=1, le=3650)

    model_config = {
        "env_prefix": "INSIDERVIEW_",
        "extra": "ignore",
    }

    def __init__(self, **values: Any) -> None:
        if "db_path" in values and "db_path_override" not in values:
            values["db_path_override"] = values.pop("db_path")
        super().__init__(**values)

    @property
    def data_dir(self) -> Path:
        return self.app_data_dir / "data"

    @property
    def logs_dir(self) -> Path:
        return self.app_data_dir / "logs"

    @property
    def db_path(self) -> Path:
        if self.db_path_override is not None:
            return self.db_path_override
        return self.data_dir / "market.sqlite3"

    def ensure_directories(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.logs_dir.mkdir(parents=True, exist_ok=True)
