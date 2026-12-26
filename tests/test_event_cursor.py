"""Reconnect clients receive bounded, role-scoped pages of committed notices."""

import json
import os
from secrets import token_urlsafe

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text

from apps.api.main import app
from apps.api.seed import seed
from apps.api.storage import engine


def client_for(monkeypatch):
    tokens = {
        role: token_urlsafe(32)
        for role in ("coordinator", "driver", "inspector", "analyst")
    }
    monkeypatch.setenv("FLOODWAY_TOKENS", json.dumps(tokens))
    return TestClient(app), {
        role: {"Authorization": f"Bearer {token}"} for role, token in tokens.items()
    }


def test_event_cursor_rejects_invalid_requests_before_database_access(monkeypatch):
    client, headers = client_for(monkeypatch)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    assert client.get("/v1/events").status_code == 401
    assert client.get("/v1/events", headers=headers["inspector"]).status_code == 403
    for query in (
        "after=-1",
        "through=-1",
        "limit=501",
        "limit=0",
        "after=9223372036854775808",
    ):
        assert (
            client.get("/v1/events?" + query, headers=headers["analyst"]).status_code
            == 422
        )


@pytest.mark.skipif(
    not os.getenv("TEST_DATABASE_URL"), reason="requires disposable PostGIS"
)
def test_reconnect_pages_pin_revision_and_keep_legacy_cursor(monkeypatch):
    assert "TEST_DATABASE_URL" in os.environ
    monkeypatch.setenv("DATABASE_URL", os.environ["TEST_DATABASE_URL"])
    engine.cache_clear()
    db = engine()
    assert not {
        "scenario",
        "audit",
        "operation",
        "road",
        "location",
        "photo",
    }.intersection(inspect(db).get_table_names()), "Use a fresh, disposable database"
    config = Config("db/alembic.ini")
    client, headers = client_for(monkeypatch)

    def page(params=None, role="coordinator"):
        return client.get("/v1/events", params=params, headers=headers[role])

    try:
        command.upgrade(config, "head")
        assert page().status_code == 404
        with db.begin() as conn:
            assert seed(conn)
            assert seed(conn, "isolated")
        first = page().json()
        assert first == {
            "version": 1,
            "events": [
                {
                    "version": 1,
                    "reason": "seed",
                    "holds": [],
                    "new_holds": [],
                    "clock": None,
                }
            ],
        }

        # Build a large committed history in one fixture transaction. The latest
        # assignment is independent of the historical notices on each page.
        with db.begin() as conn:
            conn.execute(
                text("""
                INSERT INTO audit (scenario_id, version, actor, reason, before_state, after_state)
                SELECT 'demo', rev, 'coordinator', 'fixture', '{"holds":[]}',
                    '{"holds":["request-1","request-2"],"clock":"2018-08-21T00:00:00Z"}'
                FROM generate_series(2, 105) AS rev
                """)
            )
            conn.execute(
                text("""
                UPDATE scenario
                SET version=105, payload = payload || CAST(:assignments AS jsonb)
                WHERE id='demo'
                """),
                {
                    "assignments": json.dumps(
                        {
                            "deliveries": {
                                "request-1": {"truck_id": "truck-1", "state": "held"},
                                "request-2": {"truck_id": "truck-2", "state": "held"},
                            },
                            "reservations": {
                                "request-1": {"kits": 80},
                                "request-2": {"kits": 20},
                            },
                        }
                    )
                },
            )
        monkeypatch.setenv("FLOODWAY_DRIVER_TRUCK", "truck-1")
        driver = page({"after": 1, "limit": 1}, role="driver").json()["events"][0]
        assert driver["holds"] == driver["new_holds"] == ["request-1"]
        assert page({"after": 1, "limit": 1}, role="analyst").json()["events"][0][
            "holds"
        ] == ["request-1", "request-2"]

        unpaged = page().json()
        assert [event["version"] for event in unpaged["events"]] == list(range(1, 101))
        assert unpaged["version"] == unpaged["next_after"] == 100
        assert unpaged["through"] == 105

        initial = page({"after": 99, "limit": 2}).json()
        assert (initial["version"], initial["through"], initial["next_after"]) == (
            101,
            105,
            101,
        )
        assert [row["version"] for row in initial["events"]] == [100, 101]

        # Commit a new revision between the reads, as a live writer would.
        with db.begin() as conn:
            conn.execute(
                text("""
                UPDATE scenario SET version=106 WHERE id='demo'
                """)
            )
            conn.execute(
                text("""
                INSERT INTO audit (scenario_id, version, actor, reason, before_state, after_state)
                VALUES ('demo', 106, 'analyst', 'new-write', '{}', '{}')
                """)
            )

        cursor = initial["next_after"]
        received = [row["version"] for row in initial["events"]]
        while cursor is not None:
            result = page(
                {"after": cursor, "through": initial["through"], "limit": 2}
            ).json()
            received.extend(row["version"] for row in result["events"])
            cursor = result["next_after"]
        assert received == list(range(100, 106))
        assert result["version"] == 105
        assert result["through"] == 105
        assert page({"after": 105}).json()["events"][0]["version"] == 106
        assert page({"after": unpaged["version"]}).json()["version"] == 106
        assert page({"after": 106, "through": 105}).status_code == 409
        assert page({"through": 107}).status_code == 409
        assert page({"after": 106, "through": 106, "limit": 2}).json() == {
            "version": 106,
            "through": 106,
            "next_after": None,
            "events": [],
        }
    finally:
        command.downgrade(config, "base")
        db.dispose()
        engine.cache_clear()
