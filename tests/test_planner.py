from copy import deepcopy

import pytest

from data.district import district
from packages.logistics.planner import plan


def test_urgent_first_vs_nearest():
    payload = district()
    payload["inventory"]["water_kits"] = 80
    before = deepcopy(payload)
    nearest = plan(payload, baseline=True)
    best = plan(payload)
    assert nearest["assignments"][0]["request_id"] == "request-2"
    assert nearest["unmet_urgent_kits"] == 80
    assert best["unmet_urgent_kits"] == 0 and best["travel_minutes"] == 18
    assert best["status"] == "optimal" and best["runtime_ms"] > 0
    assert best["assignments"][0]["truck_id"] == "truck-1"
    fallback = plan(payload, timeout=0)
    assert "timeout" in fallback["status"]
    assert fallback["assignments"] == nearest["assignments"]
    assert payload == before


@pytest.mark.parametrize("baseline", [True, False])
def test_constraints(baseline):
    payload = district()
    payload["statuses"] = {"short": "closed"}
    payload["requests"][0]["latest"] = "2018-08-21T08:30:00Z"
    payload["requests"][1]["kits"] = 105
    payload["inventory"]["water_kits"] = 300
    result = plan(payload, baseline=baseline)
    assert not result["assignments"]
    assert [r["reason"] for r in result["unallocated"].values()] == [
        "window",
        "capacity or availability",
        "no verified route",
    ]
    payload["requests"][0]["latest"] = "2018-08-21T08:35:00Z"
    assert plan(payload, baseline=baseline)["travel_minutes"] == 34
    payload["vehicles"][0]["available"] = False
    assert not plan(payload, baseline=baseline)["assignments"]


def test_no_duplicate_reservations():
    payload = district()
    payload["reservations"] = {"request-1": {"truck_id": "truck-1", "kits": 80}}
    payload["requests"][1]["kits"] = 41
    assert plan(payload)["unallocated"]["request-2"]["reason"] == "stock"
    payload["requests"][1]["kits"] = 40
    assigned = plan(payload)["assignments"]
    assert len(assigned) == 1
    assert (
        assigned[0]["request_id"] == "request-2"
        and assigned[0]["truck_id"] == "truck-2"
    )
