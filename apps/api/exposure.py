from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from apps.api.actions import execute, load
from apps.api.auth import require
from apps.api.domain import Action, District, Role
from apps.api.storage import engine
from apps.api.workflow import Observation, Operation
from packages.geo.access import access, inspections
from packages.geo.overlay import exposure, paths

router = APIRouter(prefix="/v1")
POPULATION = {"shelter-1": 180, "shelter-2": 95, "village-1": 42, "village-2": 60}


@router.get("/access")
def report(actor: Annotated[Role, Depends(require(Action.VIEW))]) -> dict:
    with engine().connect() as conn:
        version, payload = load(conn)
    return {
        "version": version,
        "simulated": True,
        "population": POPULATION,
        "access": access(payload, POPULATION),
        "inspections": inspections(payload, POPULATION),
        "layer": exposure(payload),
        "paths": paths(payload),
    }


@router.post("/screen/{edge_id}")
def screen(
    edge_id: str,
    command: Operation,
    actor: Annotated[Role, Depends(require(Action.IMPORT))],
) -> District:
    with engine().connect() as conn:
        _, payload = load(conn)
    layer = exposure(payload)
    if not layer or not any(
        s["edge"] == edge_id and s["warning"] for s in layer["signals"]
    ):
        raise HTTPException(409, "No available water signal for this segment")
    return execute(
        Observation(
            **command.model_dump(),
            action="import",
            edge_id=edge_id,
            captured_at=layer["captured_at"],
            reason=layer["source"] + " candidate water",
        ),
        actor,
    )
