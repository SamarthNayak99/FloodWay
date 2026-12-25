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
from apps.api.workflow import initialize
from data.district import district


@pytest.mark.skipif(
    not os.getenv("TEST_DATABASE_URL"), reason="requires disposable PostGIS"
)
def test_postgis_lifecycle(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", os.environ["TEST_DATABASE_URL"])
    engine.cache_clear()
    database = engine()
    assert not {
        "operation",
        "scenario",
        "road",
        "location",
        "audit",
    }.intersection(inspect(database).get_table_names()), (
        "Provide a fresh, disposable TEST_DATABASE_URL"
    )
    if inspect(database).has_table("alembic_version"):
        with database.connect() as connection:
            assert not connection.scalar(text("SELECT count(*) FROM alembic_version"))
    config = Config("db/alembic.ini")
    token = token_urlsafe(32)
    monkeypatch.setenv("FLOODWAY_TOKENS", json.dumps({"coordinator": token}))
    client = TestClient(app, headers={"Authorization": f"Bearer {token}"})
    try:
        command.upgrade(config, "head")
        command.downgrade(config, "base")
        assert not inspect(database).has_table("scenario")
        command.upgrade(config, "head")
        assert client.get("/v1/district").status_code == 404
        with database.begin() as connection:
            assert seed(connection)
            assert not seed(connection)
            assert connection.scalar(
                text("SELECT count(*) FROM road WHERE ST_IsValid(path)")
            ) == len(district()["edges"])
            assert connection.scalar(
                text("SELECT count(*) FROM location WHERE ST_SRID(point) = 4326")
            ) == len(district()["locations"])
        command.upgrade(config, "head")
        assert client.get("/healthz").status_code == 200
        expected = district()
        initialize(expected)
        assert client.get("/v1/district").json() == {**expected, "version": 1}
        events = client.get("/v1/audit").json()
        assert len(events) == 1
        assert events[0]["reason"] == "seed"
        assert token not in json.dumps(events)
        exercise(client, monkeypatch)
    finally:
        command.downgrade(config, "base")
        database.dispose()
        engine.cache_clear()


def exercise(client, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor

    from apps.api.domain import Role

    tokens = {role: token_urlsafe(32) for role in Role}
    monkeypatch.setenv("FLOODWAY_TOKENS", json.dumps(tokens))
    headers = {
        role: {"Authorization": f"Bearer {token}"} for role, token in tokens.items()
    }
    client.headers.update(headers["coordinator"])
    version = 1

    def act(action, role="coordinator", expected=200, **values):
        nonlocal version
        command = {
            "version": version,
            "key": token_urlsafe(12),
            "action": action,
            **values,
        }
        response = client.post("/v1/actions", json=command, headers=headers[role])
        assert response.status_code == expected, (command, response.text)
        if expected == 200:
            version = response.json()["version"]
        return response.json()

    def choices():
        return [r["minutes"] for r in client.get("/v1/routes").json()["routes"]]

    request = {"request_id": "request-1"}
    truck = {**request, "truck_id": "truck-1"}
    short = {"edge_id": "short", "reason": "flood"}
    detour = {"edge_id": "detour", "reason": "inspection"}
    assert choices() == [18, 34]
    act("plan", **truck)
    act("depart", "driver", 409, **request)
    act("approve", "driver", 403, **request)
    act("import", "analyst", **short)
    assert choices() == [34]
    act("approve", expected=409, **request)
    act("close", "authority", **detour)
    assert choices() == []
    act("report", "driver", **detour)
    act("withdraw", "driver", 403, **detour)
    act("verify", "inspector", 409, **detour)
    assert choices() == []
    act("verify", "inspector", 409, captured_at="2018-08-21T07:59:00Z", **short)
    act("verify", "inspector", **short)
    act("plan", **truck)
    approved = act("approve", **request)
    assert approved["reservations"]["request-1"]["kits"] == 80
    act("depart", "driver", 409, version=version - 1, **request)
    act("depart", "driver", **request)
    act("position", "driver", location="fork", **request)
    held = act("close", "authority", **short)
    assert held["deliveries"]["request-1"]["state"] == "held"
    act("cancel", expected=409, **request)
    act("position", "driver", 409, location="shelter-1", **request)
    act("receipt", "driver", 409, kits=80, **request)
    act("withdraw", "authority", **detour)
    assert choices() == []
    act("verify", "inspector", **detour)
    revised = act("plan", **truck)
    act("cancel", expected=409, **request)
    assert [
        plan["minutes"] for plan in revised["deliveries"]["request-1"]["plans"]
    ] == [18, 18, 30]
    resumed = act("approve", **request)
    assert resumed["reservations"] == approved["reservations"]
    act("depart", "driver", **request)
    act("receipt", "driver", 409, kits=80, **request)
    act("position", "driver", location="shelter-1", **request)
    receipt = {"version": version, "key": "replay", "kits": 80, **request}
    result = act("receipt", "driver", **receipt)
    assert result["inventory"]["water_kits"] == 40 and not result["reservations"]
    assert act("receipt", "driver", **receipt) == result
    act("receipt", "driver", 409, **{**receipt, "kits": 79})
    assert len(client.get("/v1/audit").json()) == version
    act("plan", expected=409, request_id="request-2", truck_id="truck-1")
    for rid in ("a", "b"):
        act("request", request_id=rid, destination="hospital", kits=35, priority=2)
        act("plan", request_id=rid, truck_id="truck-2")

    def approve(rid):
        return client.post(
            "/v1/actions",
            json={
                "action": "approve",
                "key": rid,
                "request_id": rid,
                "version": version,
            },
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(approve, ["a", "b"]))
    assert sorted(r.status_code for r in results) == [200, 409]
    version += 1
    final = client.get("/v1/district").json()
    assert final["version"] == version
    assert sum(r["kits"] for r in final["reservations"].values()) == 35
    winner = next(iter(final["reservations"]))
    act("approve", expected=409, request_id="b" if winner == "a" else "a")
    act("depart", "driver", request_id=winner)
    act("position", "driver", location="hospital", request_id=winner)
    partial = act("receipt", "driver", kits=30, request_id=winner)
    assert partial["deliveries"][winner]["outstanding"] == 5
    assert not partial["reservations"] and partial["inventory"]["water_kits"] == 10
    expired = act("replay", "analyst", minutes=361)
    assert expired["statuses"]["detour"] == "review"
    assert expired["statuses"]["short"] == "closed"
