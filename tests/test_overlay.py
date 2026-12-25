from data.district import district
from packages.geo.overlay import AVAILABLE, exposure
from packages.routing.routes import options


def test_available_radar_changes_verified_route_only_after_import():
    payload = district()
    assert exposure(payload) is None
    payload["clock"] = AVAILABLE
    layer = exposure(payload)
    assert layer is not None
    warnings = {signal["edge"] for signal in layer["signals"] if signal["warning"]}
    assert warnings == {"short"}
    assert (
        options(payload["edges"], "depot", "shelter-1", set())["routes"][0]["minutes"]
        == 18
    )
    assert (
        options(payload["edges"], "depot", "shelter-1", warnings)["routes"][0][
            "minutes"
        ]
        == 34
    )


def test_late_prior_layer_delays_replay():
    from packages.geo.overlay import observation_times

    event = "2018-08-21T00:00:00Z"
    delayed = "2018-08-22T01:00:00Z"
    inputs = [
        {"role": "permanent", "available_at": delayed},
        {"role": "reference", "available_at": "2018-07-28T09:00:00Z"},
        {"role": "event", "available_at": AVAILABLE, "captured_at": event},
    ]
    assert observation_times(inputs) == (event, delayed)


def test_channel_bridge_and_missing_tile_preserve_road_decisions(monkeypatch):
    from copy import deepcopy

    from shapely.geometry import box, mapping

    from packages.geo import overlay

    # A canal runs parallel to the approach without crossing its centerline.
    cells = [
        {"geometry": mapping(box(76.373, 9.4301, 76.389, 9.431)), "class": 1},
        {"geometry": mapping(box(76.394, 9.428, 76.405, 9.432)), "class": 1},
        {"geometry": mapping(box(76.421, 9.428, 76.44, 9.432)), "class": 255},
    ]
    monkeypatch.setattr(overlay, "layer", lambda: cells)
    payload = district()
    payload["clock"] = AVAILABLE
    payload["statuses"] = {
        "approach": "verified",
        "outbound": "closed",
        "short": "review",
    }
    payload["edges"] = [e for e in payload["edges"] if e["id"] in payload["statuses"]]
    for edge in payload["edges"]:
        edge["verified"] = payload["statuses"][edge["id"]] == "verified"
    before = deepcopy(payload)
    signals = exposure(payload)["signals"]
    assert {s["edge"]: s["reason"] for s in signals} == {
        "outbound": "bridge deck inspection",
        "short": "missing coverage",
    }
    assert not any(s["warning"] for s in signals)
    assert payload == before
