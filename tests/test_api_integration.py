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
@pytest.mark.parametrize(
    "scenario", ["delivery", "radar", "custody-complete", "custody-loss"]
)
def test_postgis_lifecycle(monkeypatch, scenario):
    custody = scenario.startswith("custody-")
    monkeypatch.setenv("FLOODWAY_CUSTODY", "1" if custody else "0")
    monkeypatch.setenv("DATABASE_URL", os.environ["TEST_DATABASE_URL"])
    engine.cache_clear()
    database = engine()
    assert not {
        "operation",
        "photo",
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
        if custody:
            expected["custody_policy"] = "truck-v1"
        initialize(expected)
        assert client.get("/v1/district").json() == {**expected, "version": 1}
        events = client.get("/v1/audit").json()
        assert len(events) == 1
        assert events[0]["reason"] == "seed"
        assert token not in json.dumps(events)
        if custody:
            # A changed server setting cannot alter a previously seeded exercise.
            monkeypatch.delenv("FLOODWAY_CUSTODY")
            custody_journey(client, monkeypatch, scenario)
            return
        if scenario == "radar":
            radar_journey(client, monkeypatch)
            return
        exercise(client, monkeypatch)
        from apps.api.timeline import reconstruct

        with database.begin() as connection:
            assert seed(connection, "isolated")
            fresh = reconstruct(connection, "isolated", 1)
            assert fresh.inventory["water_kits"] == 120
            assert (
                connection.scalar(
                    text("SELECT version FROM scenario WHERE id='isolated'")
                )
                == 1
            )
            assert (
                connection.scalar(text("SELECT version FROM scenario WHERE id='demo'"))
                > 1
            )
            connection.execute(text("UPDATE photo SET expires_at=now()"))
        assert client.get("/v1/photos/request-1/image").status_code == 404
        with database.connect() as connection:
            assert not connection.scalar(text("SELECT count(*) FROM photo"))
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
    initial = client.get("/v1/routes").json()
    assert initial["selected"] == initial["routes"][0]
    assert initial["exclusions"] == {}
    boundary = client.get("/v1/routes?target=shelter-2").json()
    assert boundary["selected"] is None and boundary["exclusions"] == {
        "rim": "boundary"
    }
    assert client.get("/v1/fleet").json()["status"] == "optimal"
    assert not client.get("/v1/district", headers=headers["driver"]).json()["requests"]
    act("plan", **truck)
    act("depart", "driver", 403, **request)
    act("approve", "driver", 403, **request)
    # The old exercise used an unbound radar import before the layer existed.
    # This fixture intentionally simulates a closure warning without imagery.
    assert act("import", "analyst", 409, **short)["reason"] == "evidence_unavailable"
    assert act("inject", "analyst", **short)["evidence"][-1]["source"] == "exercise"
    assert choices() == [34]
    assert client.get("/v1/routes").json()["exclusions"] == {"short": "review"}
    assert act("approve", expected=409, **request)["reason"] == "route_changed"
    act("close", "authority", **detour)
    assert choices() == []
    act("report", "driver", 422, coordinate={"lat": 94, "lon": 76}, **detour)
    report = act(
        "report", "driver", coordinate={"lat": 9.431234, "lon": 76.4245}, **detour
    )
    assert report["evidence"][-1]["coordinate"]["lat"] == 9.431
    act("withdraw", "driver", 403, **detour)
    act("verify", "inspector", 409, **detour)
    assert choices() == []
    act("verify", "inspector", 409, captured_at="2018-08-21T07:59:00Z", **short)
    act("verify", "inspector", **short)
    act("plan", **truck)
    approved = act("approve", **request)
    photo_checks(client, headers)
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
    assert (
        client.get("/v1/district").json()["inventory"]["water_kits"] == 40
        and not result["reservations"]
    )
    assert act("receipt", "driver", **receipt) == result
    assert (
        act("receipt", "driver", 409, **{**receipt, "kits": 79})["reason"]
        == "operation_conflict"
    )
    assert (
        act("receipt", "driver", 409, kits=1, **request)["reason"] == "no_reservation"
    )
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
    act("depart", "driver", 403, request_id=winner)
    monkeypatch.setenv("FLOODWAY_DRIVER_TRUCK", "truck-2")
    act("depart", "driver", request_id=winner)
    act("position", "driver", location="hospital", request_id=winner)
    partial = act("receipt", "driver", kits=30, request_id=winner)
    assert partial["deliveries"][winner]["outstanding"] == 5
    assert (
        not partial["reservations"]
        and client.get("/v1/district").json()["inventory"]["water_kits"] == 10
    )
    expired = act("replay", "analyst", minutes=361)
    assert expired["statuses"]["detour"] == "review"
    assert expired["statuses"]["short"] == "closed"

    events = client.get("/v1/events?after=2").json()["events"]
    assert [e["version"] for e in events] == list(range(3, version + 1))
    assert any(e["new_holds"] == ["request-1"] for e in events)
    # v4 closes the detour while the request has been on hold since v3.
    assert events[0]["new_holds"] == ["request-1"]
    assert events[1]["holds"] == ["request-1"] and not events[1]["new_holds"]
    audit = client.get("/v1/audit").json()
    assert audit[2]["new_holds"] == ["request-1"] and not audit[3]["new_holds"]
    assert client.get("/v1/replay?version=1").json()["inventory"]["water_kits"] == 120
    assert client.get("/v1/replay?version=2").json()["statuses"]["short"] == "verified"
    assert client.get("/v1/replay?version=3").json()["statuses"]["short"] == "review"
    assert client.get(f"/v1/replay?version={version}").json() == expired
    path = "/v1/replay/access"
    assert client.get(path, headers=headers["driver"]).status_code == 403
    assert client.get(path + "?limit=101").status_code == 422
    early = client.get(path + "?version=4&limit=2", headers=headers["analyst"]).json()
    assert early == client.get(path + "?version=4&limit=2").json()
    assert [row["version"] for row in early["history"]] == [3, 4]
    assert [row["from_depot"] for row in early["history"]] == [180, 0]
    assert not any(row["layer_available"] for row in early["history"])
    latest = client.get(path + "?limit=2").json()
    assert latest["version"] == version
    assert [row["layer_available"] for row in latest["history"]] == [False, True]
    assert latest["history"][-1]["water_kits"] == 10
    assert latest["history"][-1]["received"] == 1
    assert client.get("/v1/district").json() == expired


def photo_checks(client, headers):
    from io import BytesIO

    from PIL import Image

    path = "/v1/photos/request-1/image"
    buffer = BytesIO()
    Image.new("RGB", (20, 20)).save(buffer, "JPEG", comment=b"tracking-id")
    auth = {**headers["driver"], "Content-Type": "image/jpeg"}
    assert client.post(path, headers=auth, content=b"broken").status_code == 415
    assert (
        client.post(path, headers=auth, content=b"x" * (2**21 + 1)).status_code == 413
    )
    for _ in range(2):
        assert (
            client.post(path, headers=auth, content=buffer.getvalue()).status_code
            == 200
        )
    assert client.get(path, headers=headers["analyst"]).status_code == 403
    saved = client.get(path)
    assert saved.status_code == 200 and b"tracking-id" not in saved.content


def radar_journey(client, monkeypatch):
    from datetime import datetime

    from apps.api.domain import Role

    tokens = {role: token_urlsafe(32) for role in Role}
    monkeypatch.setenv("FLOODWAY_TOKENS", json.dumps(tokens))
    headers = {
        role: {"Authorization": f"Bearer {token}"} for role, token in tokens.items()
    }
    client.headers.update(headers["coordinator"])

    def send(role, version, action, **kwargs):
        return client.post(
            "/v1/actions",
            headers=headers[role],
            json={
                "action": action,
                "version": version,
                "key": f"{action}-{version}",
                **kwargs,
            },
        )

    def screen(edge, version, role="analyst"):
        return client.post(
            f"/v1/screen/{edge}",
            headers=headers[role],
            json={"version": version, "key": "screen-" + edge},
        )

    request = {"request_id": "request-1"}
    assert (
        send("coordinator", 1, "plan", truck_id="truck-1", **request).status_code == 200
    )
    assert send("coordinator", 2, "approve", **request).status_code == 200
    assert client.get("/v1/access").json()["layer"] is None
    assert screen("short", 3).status_code == 409
    assert (
        send("coordinator", 3, "inject", edge_id="short", reason="drill").status_code
        == 403
    )
    assert send("analyst", 3, "replay", minutes=60).status_code == 200
    layer = client.get("/v1/access").json()["layer"]
    assert screen("short", 4, "driver").status_code == 403
    for edge in ("outbound", "service", "rim"):
        assert screen(edge, 4).status_code == 409
    fabricated = send("analyst", 4, "import", edge_id="short", reason="Fictional")
    assert (
        fabricated.status_code == 409
        and fabricated.json()["reason"] == "evidence_unavailable"
    )
    held = screen("short", 4).json()
    assert held["statuses"]["short"] == "review"
    assert held["deliveries"]["request-1"]["state"] == "held"
    assert held["reservations"]["request-1"]["kits"] == 80
    radar = held["evidence"][-1]
    assert datetime.fromisoformat(radar["captured_at"]) == datetime.fromisoformat(
        layer["captured_at"]
    )
    assert datetime.fromisoformat(radar["ingested_at"]) >= datetime.fromisoformat(
        layer["available_at"]
    )
    assert screen("short", 4).json() == held
    duplicate = client.post(
        "/v1/screen/short",
        headers=headers["analyst"],
        json={"key": "another", "version": 5},
    )
    assert (
        duplicate.status_code == 409
        and duplicate.json()["reason"] == "evidence_unavailable"
    )
    stale = send("driver", 3, "depart", **request)
    assert stale.status_code == 409 and stale.json()["reason"] == "stale_revision"
    assert send("driver", 5, "depart", **request).status_code == 409
    assert send("coordinator", 2, "approve", **request).json() == held
    assert client.get("/v1/routes").json()["routes"][0]["minutes"] == 34
    events = client.get("/v1/events?after=3", headers=headers["driver"]).json()
    assert [row["version"] for row in events["events"]] == [4, 5]
    assert events["events"][-1]["new_holds"] == ["request-1"]
    assert not client.get("/v1/events?after=5").json()["events"]
    assert client.get("/v1/events?after=6").status_code == 409
    assert client.get("/v1/replay?version=4").json()["statuses"]["short"] == "verified"
    assert client.get("/v1/replay?version=5").json() == held


def custody_journey(client, monkeypatch, scenario):
    from apps.api.domain import Role

    tokens = {role: token_urlsafe(32) for role in Role}
    monkeypatch.setenv("FLOODWAY_TOKENS", json.dumps(tokens))
    headers = {
        role: {"Authorization": f"Bearer {token}"} for role, token in tokens.items()
    }
    client.headers.update(headers["coordinator"])
    rid = "request-1"
    version = 1

    def act(action, *, role="coordinator", status=200, **values):
        nonlocal version
        command = {
            "version": version,
            "request_id": rid,
            "action": action,
            "key": token_urlsafe(12),
            **values,
        }
        response = client.post("/v1/actions", json=command, headers=headers[role])
        assert response.status_code == status, response.text
        if status == 200:
            version = response.json()["version"]
        return response.json()

    act("plan", truck_id="truck-2")
    assert act("approve", status=409)["reason"] == "truck_unavailable"
    act("plan", truck_id="truck-1")
    act("approve")
    act("plan", request_id="request-2", truck_id="truck-2")
    assert (
        act("approve", request_id="request-2", status=409)["reason"]
        == "insufficient_stock"
    )
    act("depart", role="driver")
    act("position", role="driver", location="shelter-1")

    partial_command = {
        "role": "driver",
        "kits": 70,
        "version": version,
        "key": "partial",
    }
    partial = act("receipt", **partial_command)
    assert partial == act("receipt", **partial_command)
    assert partial["inventory"] == {}
    assert partial["deliveries"][rid]["state"] == "partial"
    assert partial["deliveries"][rid]["loaded"]
    assert partial["deliveries"][rid]["outstanding"] == 10
    assert partial["reservations"][rid] == {"truck_id": "truck-1", "kits": 10}
    partial_revision = version
    district_now = client.get("/v1/district").json()
    assert district_now["inventory"] == {"water_kits": 50}
    assert district_now["custody_policy"] == "truck-v1"
    assert client.get("/v1/fleet").json()["unmet_urgent_kits"] == 10
    assert act("cancel", status=409)["reason"] == "invalid_state"
    assert (
        act("receipt", role="driver", kits=11, status=409)["reason"] == "invalid_state"
    )

    resolution = {
        "resolution": "loss",
        "followup_id": "request-balance",
        "confirm": True,
        "reason": "Training write-off",
    }
    act("reconcile", role="driver", status=403, **resolution)
    act("reconcile", status=409, **{**resolution, "resolution": "return"})
    act("reconcile", status=409, **{**resolution, "confirm": False})
    act("reconcile", status=409, **{**resolution, "followup_id": "request-2"})
    assert client.get("/v1/district").json() == district_now

    if scenario == "custody-complete":
        final = {
            "role": "driver",
            "kits": 10,
            "version": version,
            "key": "balance",
        }
        accepted = act("receipt", **final)
        assert act("receipt", **final) == accepted
        assert accepted["deliveries"][rid]["state"] == "received"
        assert accepted["deliveries"][rid]["received"] == 80
        assert accepted["deliveries"][rid]["outstanding"] == 0
        act("reconcile", status=409, **resolution)
    else:
        decision = {**resolution, "version": version, "key": "writeoff"}
        accepted = act("reconcile", **decision)
        assert act("reconcile", **decision) == accepted
        assert accepted["deliveries"][rid]["followup_id"] == "request-balance"
        assert accepted["deliveries"][rid]["received"] == 70
        assert accepted["requests"][-1] == {
            "id": "request-balance",
            "destination": "shelter-1",
            "kits": 10,
            "priority": 1,
            "followup_of": rid,
        }
        event = client.get("/v1/audit").json()[-1]
        assert event["after_state"]["reconciliation"] == {
            "actor": "coordinator",
            "version": version,
            "resolution": "loss",
            "reason": "Training write-off",
            "kits": 10,
        }
        act("reconcile", status=409, **{**resolution, "followup_id": "different"})
        act("receipt", role="driver", status=409, kits=10)
        restricted = client.get("/v1/district", headers=headers["driver"]).text
        assert (
            "request-balance" not in restricted
            and "Training write-off" not in restricted
        )
        fleet = client.get("/v1/fleet").json()
        assert fleet["unmet_urgent_kits"] == 0
        assert [offer["request_id"] for offer in fleet["assignments"]] == [
            "request-balance"
        ]
        assert rid not in fleet["unallocated"]

    latest = client.get("/v1/district").json()
    assert latest["inventory"] == {"water_kits": 40}
    assert not latest["reservations"]
    assert not latest["deliveries"][rid]["loaded"]
    assert len(client.get("/v1/audit").json()) == version
    assert client.get(f"/v1/replay?version={partial_revision}").json() == district_now
    assert client.get(f"/v1/replay?version={version}").json() == latest
