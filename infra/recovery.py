"""Rehearse restoration and migration rollback in disposable local databases."""

import json
import os
import secrets
import socket
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from time import sleep
from unittest.mock import patch
from urllib.error import URLError
from urllib.request import urlopen

from fastapi.testclient import TestClient
from sqlalchemy import URL, create_engine, text
from sqlalchemy.engine import make_url

from apps.api.domain import Role
from apps.api.main import app
from apps.api.seed import seed
from apps.api.storage import engine


@contextmanager
def disposable(base: URL):
    name = "drill_" + secrets.token_hex(10)
    admin = create_engine(base, isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.exec_driver_sql("CREATE DATABASE " + name)
            try:
                yield base.set(database=name)
            finally:
                conn.exec_driver_sql("DROP DATABASE " + name)
    finally:
        admin.dispose()


def pg_env(url: URL) -> dict:
    return {
        **os.environ,
        "PGHOST": url.host or str(url.query.get("host", "")),
        "PGPORT": str(url.port or url.query.get("port", 5432)),
        "PGUSER": url.username or os.getenv("USER", ""),
        "PGPASSWORD": url.password or "",
        "PGDATABASE": str(url.database),
        "DATABASE_URL": url.render_as_string(hide_password=False),
    }


def migrate(url: URL, action="upgrade", revision="head"):
    subprocess.run(
        [sys.executable, "-m", "alembic", "-c", "db/alembic.ini", action, revision],
        env=pg_env(url),
        check=True,
    )


def totals(url: URL) -> dict:
    db = create_engine(url)
    try:
        with db.connect() as conn:
            row = conn.execute(
                text("SELECT payload, version FROM scenario WHERE id='demo'")
            ).one()
            return {
                "revision": row.version,
                "requests": len(row.payload["requests"]),
                "kits": row.payload["inventory"]["water_kits"],
                "events": conn.scalar(
                    text("SELECT count(*) FROM audit WHERE scenario_id='demo'")
                ),
            }
    finally:
        db.dispose()


@contextmanager
def fixture_client(url: URL):
    tokens = {role: secrets.token_urlsafe(32) for role in Role}
    env = {
        "DATABASE_URL": url.render_as_string(hide_password=False),
        "FLOODWAY_TOKENS": json.dumps(tokens),
    }
    with patch.dict(os.environ, env):
        engine.cache_clear()
        try:
            with TestClient(app) as client:
                yield (
                    client,
                    {
                        role: {"Authorization": f"Bearer {token}"}
                        for role, token in tokens.items()
                    },
                )
        finally:
            engine().dispose()
            engine.cache_clear()


def sample_receipt(url: URL) -> dict:
    with fixture_client(url) as (client, headers):
        version = 1
        commands: tuple[tuple[str, Role, dict[str, str | int]], ...] = (
            ("plan", Role.COORDINATOR, {"truck_id": "truck-1"}),
            ("approve", Role.COORDINATOR, {}),
            ("depart", Role.DRIVER, {}),
            ("position", Role.DRIVER, {"location": "shelter-1"}),
            ("receipt", Role.DRIVER, {"kits": 80}),
        )
        for action, role, fields in commands:
            payload = {
                "action": action,
                "key": f"restore-fixture-{action}",
                "version": version,
                "request_id": "request-1",
                **fields,
            }
            response = client.post("/v1/actions", headers=headers[role], json=payload)
            response.raise_for_status()
            version = response.json()["version"]
        if response.json()["deliveries"]["request-1"]["state"] != "received":
            raise RuntimeError("Fixture delivery was not received")
        return payload


def confirm_receipt_retry(url: URL, receipt: dict) -> None:
    with fixture_client(url) as (client, headers):
        for _ in range(2):
            response = client.post(
                "/v1/actions", headers=headers[Role.DRIVER], json=receipt
            )
            response.raise_for_status()
            if response.json()["deliveries"]["request-1"]["state"] != "received":
                raise RuntimeError("Restored receipt was not recognized")


def smoke(url: URL):
    tokens = {role: secrets.token_urlsafe(32) for role in Role}
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        address = f"http://127.0.0.1:{sock.getsockname()[1]}"
        process = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "infra.demo:build",
                "--factory",
                "--fd",
                str(sock.fileno()),
                "--no-access-log",
            ],
            pass_fds=(sock.fileno(),),
            env={**pg_env(url), "FLOODWAY_TOKENS": json.dumps(tokens)},
        )
        try:
            for _ in range(120):
                if process.poll() is not None:
                    raise RuntimeError("Demo failed to start")
                try:
                    with urlopen(address + "/healthz", timeout=1) as response:
                        if json.load(response) == {"status": "ok"}:
                            break
                except (URLError, TimeoutError):
                    sleep(0.25)
            else:
                raise RuntimeError("Demo health probe failed")
            subprocess.run(
                [
                    "node",
                    "--input-type=module",
                    "-e",
                    """
import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH ||
    (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)});
try {
 const page=await browser.newPage();
 await page.goto(process.env.DEMO);
 await page.getByLabel('Access token').fill(process.env.DEMO_TOKEN);
 await page.getByRole('button',{name:'Open console'}).click();
 await page.getByRole('button',{name:'Location directory'}).click();
 await page.getByRole('table',{name:'District locations'}).waitFor();
} finally {await browser.close()}
""",
                ],
                cwd="apps/console",
                env={
                    **os.environ,
                    "DEMO": address,
                    "DEMO_TOKEN": tokens[Role.COORDINATOR],
                },
                check=True,
                timeout=60,
            )
        finally:
            process.terminate()
            process.wait(timeout=20)


def drill(browser=False) -> dict:
    base = make_url(os.environ["TEST_DATABASE_URL"]).set(
        drivername="postgresql+psycopg"
    )
    host = base.host or base.query.get("host", os.getenv("PGHOST", ""))
    if (
        not isinstance(host, str)
        or "," in host
        or (base.host and "host" in base.query)
        or os.getenv("PGHOSTADDR")
        or os.getenv("PGSERVICE")
        or not (host in ("", "localhost", "127.0.0.1", "::1") or host.startswith("/"))
        or set(base.query) - {"host", "port"}
    ):
        raise ValueError("Use a local disposable PostgreSQL instance")
    with (
        disposable(base) as source,
        disposable(base) as target,
        TemporaryDirectory() as folder,
    ):
        migrate(source)
        db = create_engine(source)
        try:
            with db.begin() as conn:
                seed(conn)
        finally:
            db.dispose()
        receipt = sample_receipt(source)
        if browser:
            smoke(source)
        before = totals(source)
        archive = Path(folder) / "district.dump"
        subprocess.run(
            ["pg_dump", "-Fc", "-f", str(archive)], check=True, env=pg_env(source)
        )
        subprocess.run(
            [
                "pg_restore",
                "--exit-on-error",
                "--no-owner",
                "--no-acl",
                "-d",
                str(target.database),
                str(archive),
            ],
            check=True,
            env=pg_env(target),
        )
        if totals(target) != before:
            raise RuntimeError("Restore mismatch")
        # Only the clean replica is rolled back. The source and its archive survive.
        migrate(target, "downgrade", "0002")
        migrate(target)
        if browser:
            smoke(target)
        confirm_receipt_retry(target, receipt)
        if totals(target) != before:
            raise RuntimeError("Redeployment or receipt retry changed state")
        return before


if __name__ == "__main__":
    print(json.dumps(drill(browser=True)))
