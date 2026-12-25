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
