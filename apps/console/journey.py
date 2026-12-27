"""Exercise a real, isolated simulation from Chromium and the driver API."""

import json
import os
import secrets
import socket
import subprocess
import sys
from pathlib import Path
from time import sleep
from urllib.error import URLError
from urllib.request import urlopen

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text

from apps.api.domain import Role
from apps.api.seed import seed
from apps.api.storage import engine


def journey(position: str):
    database = engine()
    tables = set(inspect(database).get_table_names()) - {
        "spatial_ref_sys",
        "alembic_version",
    }
    with database.connect() as connection:
        if tables or (
            inspect(database).has_table("alembic_version")
            and connection.scalar(text("SELECT count(*) FROM alembic_version"))
        ):
            raise SystemExit("Provide an empty, disposable PostGIS TEST_DATABASE_URL")
    config = Config("db/alembic.ini")
    command.upgrade(config, "head")
    try:
        with database.begin() as connection:
            seed(connection)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            sock.listen()
            url = f"http://127.0.0.1:{sock.getsockname()[1]}"
            env = {
                **os.environ,
                "API_URL": url,
                "TEST_POSITION": position,
                "FLOODWAY_TOKENS": json.dumps(
                    {r: secrets.token_urlsafe(32) for r in Role}
                ),
            }
            process = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "apps.api.main:app",
                    "--fd",
                    str(sock.fileno()),
                    "--no-access-log",
                ],
                pass_fds=(sock.fileno(),),
                env=env,
            )
            try:
                for _ in range(100):
                    if process.poll() is not None:
                        raise RuntimeError("Temporary API exited")
                    try:
                        with urlopen(url + "/healthz", timeout=1):
                            break
                    except (URLError, TimeoutError):
                        sleep(0.1)
                else:
                    raise RuntimeError("Temporary API unavailable")
                subprocess.run(
                    ["node", "../field/tests/drill.mjs"]
                    if position == "field"
                    else [
                        "node_modules/.bin/playwright",
                        "test",
                        "operations.spec.ts"
                        if position == "workspace"
                        else "journey.spec.ts",
                    ],
                    cwd=Path(__file__).parent,
                    env=env,
                    check=True,
                )
            finally:
                process.terminate()
                process.wait(timeout=15)
    finally:
        command.downgrade(config, "base")


if __name__ == "__main__":
    if not os.getenv("TEST_DATABASE_URL"):
        raise SystemExit("Provide an empty, disposable PostGIS TEST_DATABASE_URL")
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    for position in (
        ("field",) if "--field" in sys.argv else ("workspace", "fork", "beyond")
    ):
        journey(position)
