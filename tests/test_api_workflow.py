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


def test_legacy_import_replays_but_cannot_be_reissued():
    from packages.logistics.conflicts import Conflict, Reason

    data = district()
    initialize(data)
    legacy = adapter.validate_python(
        {
            "action": "import",
            "version": 1,
            "key": "previous",
            "edge_id": "short",
            "reason": "Training exercise",
        }
    )
    with pytest.raises(Conflict) as error:
        apply(data, legacy, Role.ANALYST)
    assert error.value.reason == Reason.EVIDENCE
    assert data["clock"] == district()["clock"]
    apply(data, legacy, Role.ANALYST, historical=True)
    assert data["statuses"]["short"] == "review"
    assert data["evidence"][-1]["source"] == "radar"


def test_partial_return_only_after_confirmed_depot_handoff():
    from packages.logistics.conflicts import Conflict, Reason
    from packages.logistics.planner import candidates

    # An independent depot handoff fixture, not an invented reverse trip
    # through the one-way Kuttanad graph.
    data = district()
    initialize(data)
    data["custody_policy"] = "truck-v1"
    data["inventory"]["water_kits"] = 50
    data["reservations"]["request-1"] = {"truck_id": "truck-1", "kits": 10}
    trip = data["deliveries"]["request-1"]
    trip.update(
        state="partial",
        truck_id="truck-1",
        location="depot",
        loaded=True,
        received=70,
        outstanding=10,
    )
    resolution = {
        "request_id": "request-1",
        "reason": "Returned to store",
        "confirm": True,
        "resolution": "return",
        "followup_id": "balance",
    }
    assert candidates(data)[2] == 40
    data["vehicles"][0]["location"] = "shelter-1"
    with pytest.raises(Conflict) as error:
        run(data, Role.COORDINATOR, "reconcile", **resolution)
    assert error.value.reason == Reason.VEHICLE
    data["vehicles"][0]["location"] = "depot"
    run(data, Role.COORDINATOR, "reconcile", **resolution)
    offers, pending, free = candidates(data)
    assert free == 50
    assert "request-1" not in pending
    assert pending["balance"]["kits"] == 10
    assert any(offer["request_id"] == "balance" for offer in offers)
    assert data["deliveries"]["request-1"]["received"] == 70
    assert not data["reservations"]


@pytest.mark.parametrize("kits", [80, 81, 11])
def test_over_receipt_in_custody_cannot_consume_more_than_the_balance(kits):
    data = district()
    data["custody_policy"] = "truck-v1"
    initialize(data)
    req = {"request_id": "request-1"}
    run(data, Role.COORDINATOR, "plan", truck_id="truck-1", **req)
    run(data, Role.COORDINATOR, "approve", **req)
    run(data, Role.DRIVER, "depart", **req)
    run(data, Role.DRIVER, "position", location="shelter-1", **req)
    run(data, Role.DRIVER, "receipt", kits=70, **req)
    before = deepcopy(data)
    with pytest.raises(ValueError):
        run(data, Role.DRIVER, "receipt", kits=kits, **req)
    assert data == before
    run(data, Role.DRIVER, "receipt", kits=5, **req)
    assert data["deliveries"]["request-1"]["outstanding"] == 5
    assert data["reservations"]["request-1"]["kits"] == 5
    run(data, Role.DRIVER, "receipt", kits=5, **req)
    assert data["deliveries"]["request-1"]["state"] == "received"
    assert data["inventory"]["water_kits"] == 40
