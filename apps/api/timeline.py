"""Read projections. Replaying a journal creates a private in-memory snapshot."""

from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import TypeAdapter
from sqlalchemy import Connection, text

from apps.api.actions import load
from apps.api.auth import identity
from apps.api.domain import Contract, District, Role
from apps.api.exposure import POPULATION
from apps.api.field import assigned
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


@router.get("/fleet")
def fleet(actor: Annotated[Role, Depends(observer)], baseline: bool = False) -> dict:
    with engine().connect() as conn:
        version, payload = load(conn)
    return {"version": version, **plan(payload, baseline=baseline)}


@router.get("/events")
def events(
    actor: Annotated[Role, Depends(identity)], after: Annotated[int, Query(ge=0)] = 0
) -> dict:
    with engine().connect() as conn:
        version, payload = load(conn)
        if actor not in (Role.DRIVER, Role.ANALYST, Role.COORDINATOR):
            raise HTTPException(403, "Permission denied")
        if after > version:
            raise HTTPException(409, "Reset the event cursor")
        rows = conn.execute(
            text("""
            SELECT version,reason,before_state,after_state FROM audit
            WHERE scenario_id='demo' AND version>:after AND version<=:version
            ORDER BY version
            """),
            {"after": after, "version": version},
        )
        result = []
        for row in rows:
            held = row.after_state.get("holds", [])
            if actor == Role.DRIVER:
                held = [k for k in held if k in assigned(payload)]
            result.append(
                {
                    "version": row.version,
                    "reason": row.reason,
                    "holds": held,
                    "new_holds": sorted(
                        set(held) - set(row.before_state.get("holds", []))
                    ),
                    "clock": row.after_state.get("clock"),
                }
            )
    return {"version": version, "events": result}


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
        apply(snapshot, operation, Role(row.actor))
        cursor += 1
        if visit:
            visit(cursor, snapshot)
    if cursor != version:
        raise HTTPException(404, "Unknown revision")
    return District.model_validate({**snapshot, "version": version})


@router.get("/replay")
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
