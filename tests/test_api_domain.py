import pytest
from pydantic import ValidationError

from apps.api.domain import (
    PERMISSIONS,
    Action,
    Coordinate,
    Error,
    Role,
    State,
    Transition,
)


def test_wire_roundtrip():
    for example in (
        Coordinate(lon=76.41, lat=9.4),
        Transition(before=State.APPROVED, after=State.DISPATCHED),
        Error(code="conflict", message="Stale version"),
    ):
        assert type(example).model_validate_json(example.model_dump_json()) == example


@pytest.mark.parametrize(
    "lat,lon",
    [(90.1, 0), (-91, 10), (1, 181), (1, -181), (float("nan"), 1), (0, True), ("9", 1)],
)
def test_invalid_coordinate(lat, lon):
    with pytest.raises(ValidationError):
        Coordinate(lat=lat, lon=lon)


@pytest.mark.parametrize(
    "before,after",
    [
        ("requested", "approved"),
        ("held", "dispatched"),
        ("planned", "dispatched"),
        ("approved", "received"),
        ("received", "planned"),
        ("cancelled", "approved"),
    ],
)
def test_invalid_transition(before, after):
    with pytest.raises(ValidationError):
        Transition(before=before, after=after)


def test_separation_of_duties():
    assert set(PERMISSIONS) == set(Role)
    for action, expected in [
        (Action.APPROVE, Role.COORDINATOR),
        (Action.WITHDRAW, Role.AUTHORITY),
        (Action.CLOSE, Role.AUTHORITY),
        (Action.VERIFY, Role.INSPECTOR),
        (Action.RECEIPT, Role.DRIVER),
    ]:
        assert {r for r in Role if action in PERMISSIONS[r]} == {expected}
