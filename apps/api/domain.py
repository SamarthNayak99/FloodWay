"""Public types and invariants shared by the simulation endpoints."""

from enum import StrEnum
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Coordinate(Contract):
    lon: float = Field(ge=-180, le=180, strict=True)
    lat: float = Field(ge=-90, le=90, strict=True)


class Role(StrEnum):
    COORDINATOR = "coordinator"
    DRIVER = "driver"
    INSPECTOR = "inspector"
    AUTHORITY = "authority"
    ANALYST = "analyst"


class Action(StrEnum):
    VIEW = "view"
    REQUEST = "request"
    PLAN = "plan"
    APPROVE = "approve"
    CANCEL = "cancel"
    DEPART = "depart"
    POSITION = "position"
    RECEIPT = "receipt"
    REPORT = "report"
    VERIFY = "verify"
    CLOSE = "close"
    WITHDRAW = "withdraw"
    IMPORT = "import"
    REPLAY = "replay"
    AUDIT = "audit"


PERMISSIONS = {
    Role.COORDINATOR: {
        Action.VIEW,
        Action.REQUEST,
        Action.PLAN,
        Action.APPROVE,
        Action.CANCEL,
        Action.REPORT,
        Action.AUDIT,
    },
    Role.DRIVER: {
        Action.VIEW,
        Action.DEPART,
        Action.POSITION,
        Action.RECEIPT,
        Action.REPORT,
    },
    Role.INSPECTOR: {Action.VIEW, Action.REPORT, Action.VERIFY},
    Role.AUTHORITY: {Action.VIEW, Action.CLOSE, Action.WITHDRAW},
    Role.ANALYST: {Action.VIEW, Action.IMPORT, Action.REPLAY},
}


class State(StrEnum):
    REQUESTED = "requested"
    PLANNED = "planned"
    APPROVED = "approved"
    DISPATCHED = "dispatched"
    HELD = "held"
    PARTIAL = "partial"
    RECEIVED = "received"
    CANCELLED = "cancelled"


TRANSITIONS: dict[State, set[State]] = {
    State.REQUESTED: {State.PLANNED, State.HELD, State.CANCELLED},
    State.PLANNED: {State.APPROVED, State.HELD, State.CANCELLED},
    State.APPROVED: {State.DISPATCHED, State.HELD, State.CANCELLED},
    State.DISPATCHED: {State.HELD, State.PARTIAL, State.RECEIVED},
    State.HELD: {State.PLANNED, State.CANCELLED},
    State.PARTIAL: {State.RECEIVED, State.HELD, State.CANCELLED},
    State.RECEIVED: set(),
    State.CANCELLED: set(),
}


class Transition(Contract):
    before: State
    after: State

    @model_validator(mode="after")
    def check_order(self) -> Self:
        if self.after not in TRANSITIONS[self.before]:
            raise ValueError("invalid delivery transition")
        return self


class Error(Contract):
    code: str
    message: str


class Location(Coordinate):
    id: str
    kind: str
    name: str


class Edge(Contract):
    id: str
    source: str
    target: str
    minutes: int = Field(gt=0)
    length_m: int = Field(gt=0)
    bridge: bool
    boundary: bool
    verified: bool
    restrictions: list[str]


class Vehicle(Contract):
    id: str
    capacity: int = Field(gt=0)
    location: str


class Demand(Contract):
    id: str
    destination: str
    kits: int = Field(gt=0)
    priority: int = Field(gt=0)


class District(Contract):
    version: int = Field(gt=0)
    simulated: bool
    seed: int
    clock: str
    locations: list[Location]
    edges: list[Edge]
    inventory: dict[str, int]
    vehicles: list[Vehicle]
    requests: list[Demand]
    statuses: dict[str, str] = Field(default_factory=dict)
    deliveries: dict[str, dict] = Field(default_factory=dict)
    reservations: dict[str, dict] = Field(default_factory=dict)
    evidence: list[dict] = Field(default_factory=list)
