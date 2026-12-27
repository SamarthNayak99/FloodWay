from typing import Annotated

from fastapi import APIRouter, Depends

from apps.api.actions import execute, load
from apps.api.auth import require
from apps.api.domain import Action, District, Role
from apps.api.projections import AccessReport
from apps.api.storage import engine
from apps.api.workflow import Identifier, Operation, screen_command
from packages.geo.access import access, inspections
from packages.geo.overlay import exposure, paths

router = APIRouter(prefix="/v1")
POPULATION = {"shelter-1": 180, "shelter-2": 95, "village-1": 42, "village-2": 60}


@router.get("/access", response_model=AccessReport)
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


@router.post("/screen/{edge_id}", response_model_exclude_unset=True)
def screen(
    edge_id: Identifier,
    command: Operation,
    actor: Annotated[Role, Depends(require(Action.IMPORT))],
) -> District:
    with engine().connect() as conn:
        _, payload = load(conn)
    return execute(screen_command(payload, edge_id, command), actor)
