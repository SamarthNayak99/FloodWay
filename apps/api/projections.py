"""Versioned, read-only views shared by the coordinator and field clients."""

from typing import Literal

from pydantic import Field

from apps.api.domain import Contract, Route


class RouteOptions(Contract):
    version: int
    routes: list[Route]
    unresolved: list[str]
    selected: Route | None
    exclusions: dict[str, str]


class FleetAssignment(Route):
    request_id: str
    truck_id: str
    kits: int
    priority: int


class Unallocated(Contract):
    kits: int
    priority: int
    reason: str


class FleetProposal(Contract):
    version: int
    status: str
    assignments: list[FleetAssignment]
    unallocated: dict[str, Unallocated]
    unmet_urgent_kits: int
    travel_minutes: int
    runtime_ms: float


class AccessCount(Contract):
    served: list[str]
    people: int


class Inspection(Contract):
    edge: str
    reason: str
    gains: dict[str, int]
    people: int


class RadarSignal(Contract):
    edge: str
    reason: str
    warning: bool


Point = tuple[float, float]


class Polygon(Contract):
    type: Literal["Polygon"]
    coordinates: list[list[Point]]


class RadarCell(Contract):
    geometry: Polygon
    classification: Literal[1, 2, 255] = Field(alias="class")


class RadarLayer(Contract):
    available_at: str
    captured_at: str
    source: str
    cells: list[RadarCell]
    signals: list[RadarSignal]


class AccessReport(Contract):
    version: int
    simulated: Literal[True]
    population: dict[str, int]
    access: dict[str, AccessCount]
    inspections: list[Inspection]
    layer: RadarLayer | None
    paths: dict[str, list[Point]]
