import json
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import Connection, text

from apps.api.auth import identity, require
from apps.api.domain import PERMISSIONS, Action, District, Role
from apps.api.field import assigned, view
from apps.api.projections import RouteOptions
from apps.api.storage import audit, engine
from apps.api.workflow import Command, Observation, apply, initialize, routes
from packages.logistics.conflicts import Conflict, Reason

router = APIRouter(prefix="/v1")


@router.get("/me")
def me(actor: Annotated[Role, Depends(identity)]) -> dict[str, Role]:
    return {"role": actor}


def load(connection: Connection, *, lock: bool = False) -> tuple[int, dict]:
    query = "SELECT version, payload FROM scenario WHERE id='demo'"
    row = connection.execute(
        text(query + " FOR UPDATE" if lock else query)
    ).one_or_none()
    if row is None:
        raise HTTPException(404, "District not seeded")
    if "deliveries" not in row.payload:
        initialize(row.payload)
    return row.version, row.payload


@router.get("/district", response_model_exclude_unset=True)
def district(actor: Annotated[Role, Depends(require(Action.VIEW))]) -> District:
    with engine().connect() as connection:
        version, payload = load(connection)
    return view(actor, payload, version)


@router.get("/routes", response_model=RouteOptions)
def get_routes(
    actor: Annotated[Role, Depends(require(Action.VIEW))],
    source: str = "depot",
    target: str = "shelter-1",
) -> dict:
    with engine().connect() as connection:
        version, payload = load(connection)
    try:
        result = routes(payload, source, target)
        excluded = {}
        for edge in payload["edges"]:
            key = edge["id"]
            if key not in result["unresolved"]:
                continue
            status = payload["statuses"].get(key, "unknown")
            excluded[key] = (
                "boundary" if edge["boundary"] and status != "closed" else status
            )
        return {
            **result,
            "version": version,
            "selected": result["routes"][0] if result["routes"] else None,
            "exclusions": excluded,
        }
    except ValueError:
        raise HTTPException(422, "Invalid route") from None


def summary(payload: dict, command: Command) -> dict:
    rid = getattr(command, "request_id", None)
    edge_id = getattr(command, "edge_id", None)
    return {
        "clock": payload["clock"],
        "request": rid,
        "state": payload["deliveries"].get(rid, {}).get("state"),
        "reconciliation": payload["deliveries"].get(rid, {}).get("reconciliation"),
        "followup_id": payload["deliveries"].get(rid, {}).get("followup_id"),
        "edge": edge_id,
        "status": payload["statuses"].get(edge_id),
        "inventory": payload["inventory"]["water_kits"],
        "reserved": sum(r["kits"] for r in payload["reservations"].values()),
        "holds": sorted(
            k for k, v in payload["deliveries"].items() if v["state"] == "held"
        ),
    }


@router.post("/actions", response_model_exclude_unset=True)
def execute(command: Command, actor: Annotated[Role, Depends(identity)]) -> District:
    if isinstance(command, Observation) and command.coordinate:
        command.coordinate.lon = round(command.coordinate.lon, 3)
        command.coordinate.lat = round(command.coordinate.lat, 3)
    if Action(command.action) not in PERMISSIONS[actor]:
        raise HTTPException(403, "Permission denied")
    with engine().begin() as connection:
        version, payload = load(connection, lock=True)
        params = {
            "actor": actor,
            "key": command.key,
            "command": command.model_dump_json(),
            "version": version + 1,
        }
        duplicate = connection.scalar(
            text("""SELECT command = CAST(:command AS jsonb) FROM operation
                    WHERE scenario_id='demo' AND actor=:actor AND key=:key"""),
            params,
        )
        if duplicate:
            return view(actor, payload, version)
        if duplicate is False:
            raise Conflict(
                Reason.DUPLICATE, "This operation key was used for a different action."
            )
        if command.version != version:
            raise Conflict(
                Reason.STALE,
                "The district changed. Refresh and review the current revision.",
            )
        if (
            actor == Role.DRIVER
            and hasattr(command, "request_id")
            and command.request_id not in assigned(payload)
        ):
            raise HTTPException(403, "Not assigned")
        before = summary(payload, command)
        try:
            apply(payload, command, actor)
        except Conflict:
            raise
        except ValueError:
            raise Conflict(
                Reason.STATE, "This action is unavailable in the current state."
            ) from None
        result = District.model_validate({**payload, "version": version + 1})
        connection.execute(
            text("""UPDATE scenario SET version=version+1,
            payload=CAST(:payload AS jsonb) WHERE id='demo'"""),
            {"payload": json.dumps(payload)},
        )
        audit(
            connection,
            "demo",
            version + 1,
            actor,
            command.action,
            before,
            summary(payload, command),
        )
        connection.execute(
            text("""INSERT INTO operation (scenario_id,actor,key,version,command)
            VALUES ('demo',:actor,:key,:version,CAST(:command AS jsonb))"""),
            params,
        )
        return view(actor, payload, result.version)
