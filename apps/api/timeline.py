"""Read projections. Replaying a journal creates a private in-memory snapshot."""

from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import Field, TypeAdapter
from sqlalchemy import Connection, text

from apps.api.actions import load
from apps.api.auth import identity
from apps.api.domain import Contract, District, Role
from apps.api.exposure import POPULATION
from apps.api.field import assigned
from apps.api.projections import FleetProposal
from apps.api.storage import engine
from apps.api.workflow import Command, apply, initialize
from data.district import district
from packages.geo.access import access
from packages.geo.overlay import AVAILABLE
from packages.logistics.planner import plan

router = APIRouter(prefix="/v1")
command_schema = TypeAdapter(Command)


def observer(role: Annotated[Role, Depends(identity)]) -> Role:
    if role not in (Role.COORDINATOR, Role.ANALYST):
        raise HTTPException(403, "Permission denied")
    return role


@router.get("/fleet", response_model=FleetProposal)
def fleet(actor: Annotated[Role, Depends(observer)], baseline: bool = False) -> dict:
    with engine().connect() as conn:
        version, payload = load(conn)
    return {"version": version, **plan(payload, baseline=baseline)}


MAX_REVISION = 2**63 - 1
DEFAULT_EVENT_LIMIT = 100
MAX_EVENT_LIMIT = 500


class EventNotice(Contract):
    version: int
    reason: str
    holds: list[str]
    new_holds: list[str]
    clock: str | None


class EventPage(Contract):
    version: int = Field(
        description="Cursor through the events delivered by this response."
    )
    events: list[EventNotice]
    through: int | None = Field(
        default=None, description="Upper revision of this snapshot."
    )
    next_after: int | None = Field(
        default=None, description="Pass as after to fetch the next page."
    )


@router.get("/events", response_model_exclude_unset=True)
def events(
    actor: Annotated[Role, Depends(identity)],
    after: Annotated[int, Query(ge=0, le=MAX_REVISION)] = 0,
    through: Annotated[
        int | None,
        Query(ge=0, le=MAX_REVISION, description="Upper revision from the first page"),
    ] = None,
    limit: Annotated[
        int | None,
        Query(ge=1, le=MAX_EVENT_LIMIT, description="Page size. Default: 100 events"),
    ] = None,
) -> EventPage:
    """Read committed notices after a cursor. Reuse through on each page to exclude later writes."""
    if actor not in (Role.DRIVER, Role.ANALYST, Role.COORDINATOR):
        raise HTTPException(403, "Permission denied")
    size = limit if limit is not None else DEFAULT_EVENT_LIMIT
    with engine().connect() as conn:
        if actor == Role.DRIVER:
            scenario = conn.execute(
                text("""
                SELECT version, payload->'deliveries' AS deliveries,
                    payload->'reservations' AS reservations
                FROM scenario WHERE id='demo'
            """)
            ).one_or_none()
            if scenario is None:
                raise HTTPException(404, "District not seeded")
            version = scenario.version
            driver_scope = assigned(
                {
                    "deliveries": scenario.deliveries or {},
                    "reservations": scenario.reservations or {},
                }
            )
        else:
            version = conn.scalar(text("SELECT version FROM scenario WHERE id='demo'"))
            if version is None:
                raise HTTPException(404, "District not seeded")
            driver_scope = None
        upper = version if through is None else through
        if after > upper or upper > version:
            raise HTTPException(409, "Reset the event cursor")
        rows = conn.execute(
            text("""
            SELECT version, reason, before_state->'holds' AS previous,
                after_state->'holds' AS holds, after_state->>'clock' AS clock
            FROM audit
            WHERE scenario_id='demo' AND version>:after AND version<=:through
            ORDER BY version
            LIMIT :size
            """),
            {"after": after, "through": upper, "size": size + 1},
        ).all()
    result = []
    for row in rows[:size]:
        held = row.holds or []
        if driver_scope is not None:
            held = [key for key in held if key in driver_scope]
        result.append(
            EventNotice(
                version=row.version,
                reason=row.reason,
                holds=held,
                new_holds=sorted(set(held) - set(row.previous or [])),
                clock=row.clock,
            )
        )

    # Preserve the small unpaged response and let legacy pollers advance only
    # through delivered notices when the default page limit truncates history.
    if len(rows) > size:
        cursor = result[-1].version
        return EventPage(
            version=cursor, events=result, through=upper, next_after=cursor
        )
    if through is not None or limit is not None:
        return EventPage(version=upper, events=result, through=upper, next_after=None)
    return EventPage(version=upper, events=result)


def reconstruct(
    connection: Connection,
    scenario: str,
    version: int,
    visit: Callable[[int, dict], None] | None = None,
) -> District:
    seed = connection.scalar(
        text("""
        SELECT after_state FROM audit WHERE scenario_id=:scenario AND version=1
        """),
        {"scenario": scenario},
    )
    if not seed:
        raise HTTPException(404, "Unknown scenario")
    snapshot = district(seed["seed"])
    # A policy is fixed at seed time. Never reinterpret existing journals
    # when starting the server with different exercise settings.
    if "custody_policy" in seed:
        snapshot["custody_policy"] = seed["custody_policy"]
    initialize(snapshot)
    journal = connection.execute(
        text("""
        SELECT version, actor, command FROM operation
        WHERE scenario_id=:scenario AND version<=:version ORDER BY version
        """),
        {"scenario": scenario, "version": version},
    )
    cursor = 1
    if visit:
        visit(cursor, snapshot)
    for row in journal:
        operation = command_schema.validate_python(row.command)
        if row.version != cursor + 1 or operation.version != cursor:
            raise HTTPException(409, "Incomplete scenario history")
        apply(snapshot, operation, Role(row.actor), historical=True)
        cursor += 1
        if visit:
            visit(cursor, snapshot)
    if cursor != version:
        raise HTTPException(404, "Unknown revision")
    return District.model_validate({**snapshot, "version": version})


@router.get("/replay", response_model_exclude_unset=True)
def replay(
    actor: Annotated[Role, Depends(observer)],
    version: Annotated[int, Query(ge=1, le=2**63 - 1)] = 1,
) -> District:
    with engine().connect() as conn:
        return reconstruct(conn, "demo", version)


class AccessPoint(Contract):
    version: int
    clock: str
    from_depot: int
    to_depot: int
    from_hospital: int
    to_hospital: int
    received: int
    water_kits: int
    layer_available: bool


class AccessHistory(Contract):
    simulated: Literal[True] = True
    version: int
    history: list[AccessPoint]


@router.get("/replay/access")
def access_history(
    actor: Annotated[Role, Depends(observer)],
    version: Annotated[int | None, Query(ge=1, le=2**63 - 1)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> AccessHistory:
    """Return directed population counts as known at each recorded revision."""
    history: list[AccessPoint] = []
    with engine().connect() as conn:
        latest, _ = load(conn)
        end = version or latest
        if end > latest:
            raise HTTPException(404, "Unknown revision")

        def collect(cursor: int, snapshot: dict) -> None:
            if cursor <= end - limit:
                return
            counts = access(snapshot, POPULATION)
            history.append(
                AccessPoint.model_validate(
                    {
                        "version": cursor,
                        "clock": snapshot["clock"],
                        **{name: value["people"] for name, value in counts.items()},
                        "water_kits": snapshot["inventory"]["water_kits"],
                        "received": sum(
                            d["state"] == "received"
                            for d in snapshot["deliveries"].values()
                        ),
                        "layer_available": datetime.fromisoformat(snapshot["clock"])
                        >= datetime.fromisoformat(AVAILABLE),
                    }
                )
            )

        reconstruct(conn, "demo", end, collect)
    return AccessHistory(version=end, history=history)
