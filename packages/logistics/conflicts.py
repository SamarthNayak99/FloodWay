"""Public, non-sensitive reasons for refusing an exercise operation."""

from enum import StrEnum


class Reason(StrEnum):
    STALE = "stale_revision"
    DUPLICATE = "operation_conflict"
    ROUTE = "route_changed"
    VEHICLE = "truck_unavailable"
    STOCK = "insufficient_stock"
    RESERVATION = "no_reservation"
    EVIDENCE = "evidence_unavailable"
    STATE = "invalid_state"


class Conflict(ValueError):
    """A rejected command with an explanation suitable for the calling role."""

    def __init__(self, reason: Reason, message: str):
        super().__init__(message)
        self.reason = reason
