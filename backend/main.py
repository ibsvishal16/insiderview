"""CLI Entrypoint for Insiderview Desktop Python Backend Sidecar."""

from __future__ import annotations

import argparse
import os
import sys

import uvicorn

from app.config import BackendSettings
from app.server import create_app


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Insiderview Desktop FastAPI Sidecar")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (must be 127.0.0.1)")
    parser.add_argument("--port", type=int, required=True, help="Dynamic local port")
    parser.add_argument("--parent-pid", type=int, default=None, help="Parent Electron PID")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if args.host != "127.0.0.1":
        sys.stderr.write("Security error: Backend must bind exclusively to 127.0.0.1\n")
        sys.exit(1)

    session_token = os.environ.get("INSIDERVIEW_SESSION_TOKEN", "").strip()
    if not session_token:
        sys.stderr.write("Security error: INSIDERVIEW_SESSION_TOKEN environment variable is required\n")
        sys.exit(1)

    settings = BackendSettings(
        host=args.host,
        port=args.port,
        session_token=session_token,
        parent_pid=args.parent_pid,
    )
    app = create_app(settings)
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=args.port,
        log_level="warning",
        access_log=False,
    )
    server = uvicorn.Server(config)
    app.state.uvicorn_server = server
    server.run()


if __name__ == "__main__":
    main()
