from copy import deepcopy

import pytest
from pydantic import TypeAdapter

from apps.api.domain import Role
from apps.api.workflow import Command, apply, initialize
from data.district import district

adapter = TypeAdapter(Command)


def run(snapshot, role, action, **fields):
    staged = deepcopy(snapshot)
    command = adapter.validate_python(
        {"action": action, "key": "test", "version": 1, **fields}
    )
    apply(staged, command, role)
    snapshot.update(staged)


def test_extreme_capture_time_rejected():
    snapshot = district()
    initialize(snapshot)
    with pytest.raises(ValueError, match="future"):
        run(
            snapshot,
            Role.INSPECTOR,
            "verify",
            edge_id="approach",
            reason="reinspection",
            captured_at="9999-12-31T23:59:59Z",
        )


def test_no_return_from_one_way_branch():
    snapshot = district()
    initialize(snapshot)
    request = {"request_id": "request-1"}
    plan = {**request, "truck_id": "truck-1"}
    coordinator = Role.COORDINATOR
    driver = Role.DRIVER
    detour = {"edge_id": "detour", "reason": "inspection"}
    run(snapshot, Role.AUTHORITY, "close", **detour)
    run(snapshot, coordinator, "plan", **plan)
    run(snapshot, coordinator, "approve", **request)
    run(snapshot, driver, "depart", **request)
    run(snapshot, driver, "position", location="beyond", **request)
    run(snapshot, Role.AUTHORITY, "close", edge_id="short", reason="flood")
    run(snapshot, Role.AUTHORITY, "withdraw", **detour)
    run(snapshot, Role.INSPECTOR, "verify", **detour)
    run(snapshot, coordinator, "plan", **plan)
    assert snapshot["deliveries"]["request-1"]["state"] == "held"
    with pytest.raises(ValueError):
        run(snapshot, coordinator, "approve", **request)
    with pytest.raises(ValueError):
        run(snapshot, driver, "position", location="shelter-1", **request)
    with pytest.raises(ValueError):
        run(snapshot, driver, "receipt", kits=80, **request)
    assert snapshot["reservations"]["request-1"]["kits"] == 80
    assert snapshot["inventory"]["water_kits"] == 120


@pytest.mark.parametrize("action", ["approve", "depart"])
@pytest.mark.parametrize(
    "change", ["unavailable", "restriction", "boundary", "travel_time", "stock"]
)
def test_changed_trip_requires_replanning(action, change):
    data = district()
    initialize(data)
    request = {"request_id": "request-1"}
    run(data, Role.COORDINATOR, "plan", truck_id="truck-1", **request)
    if action == "depart":
        run(data, Role.COORDINATOR, "approve", **request)
    edge = next(e for e in data["edges"] if e["id"] == "short")
    if change == "unavailable":
        data["vehicles"][0]["available"] = False
    elif change == "restriction":
        edge["restrictions"].append("no-truck")
    elif change == "boundary":
        edge["boundary"] = True
    elif change == "travel_time":
        edge["minutes"] += 1
    else:
        data["reservations"]["other"] = {"truck_id": "truck-2", "kits": 50}
    before = deepcopy(data)
    with pytest.raises(ValueError):
        run(
            data,
            Role.DRIVER if action == "depart" else Role.COORDINATOR,
            action,
            **request,
        )
    assert data == before
