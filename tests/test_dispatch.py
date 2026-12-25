import pytest

from data.district import district
from packages.logistics.stock import receive, release, reserve
from packages.routing.routes import graph, options


def test_network():
    edges = district()["edges"]
    roads = graph(edges)
    assert roads["fork"]["beyond"]["outbound"]["bridge"]
    assert not roads.has_edge("beyond", "fork")
    assert len(roads["fork"]["hospital"]) == 2
    assert len(options(edges, "fork", "hospital", set())["routes"]) == 2
    assert options(edges, "depot", "shelter-2", set()) == {
        "routes": [],
        "unresolved": ["rim"],
    }
    assert not options(edges, "depot", "village-2", set())["routes"]
    with pytest.raises(ValueError):
        graph(edges + edges)


def test_replan():
    edges = district()["edges"]

    def routes(blocked, start="depot"):
        return options(edges, start, "shelter-1", blocked)

    assert [r["minutes"] for r in routes(set())["routes"]] == [18, 34]
    assert routes({"short"})["routes"] == [
        {"edges": ["approach", "detour"], "minutes": 34}
    ]
    assert routes({"short"}, "fork")["routes"][0]["minutes"] == 30
    assert not routes({"short"}, "beyond")["routes"]
    assert routes({"short", "detour"}) == {
        "routes": [],
        "unresolved": ["detour", "short"],
    }
    edges[1]["restrictions"].append("no-truck")
    assert routes(set())["routes"][0]["minutes"] == 34
    edges[3]["verified"] = False
    assert not routes(set())["routes"]


def test_stock():
    payload = district()
    payload["requests"][1]["kits"] = 41
    with pytest.raises(ValueError):
        reserve(payload, "request-1", "truck-2")
    for _ in range(2):
        reserve(payload, "request-1", "truck-1")
    with pytest.raises(ValueError):
        reserve(payload, "request-2", "truck-2")
    with pytest.raises(ValueError):
        receive(payload, "request-1", 81)
    receive(payload, "request-1", 70)
    with pytest.raises(ValueError):
        receive(payload, "request-1", 70)
    assert payload["inventory"]["water_kits"] == 50
    reserve(payload, "request-2", "truck-2")
    release(payload, "request-2")
    assert not payload["reservations"]
