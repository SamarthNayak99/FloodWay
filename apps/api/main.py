import json
from datetime import datetime
from http import HTTPStatus
from typing import Annotated

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import computed_field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from starlette.exceptions import HTTPException as StarletteHTTPException

from apps.api import exposure, field, timeline
from apps.api.actions import router
from apps.api.auth import require
from apps.api.domain import Action, Contract, Error, Role
from apps.api.storage import engine
from packages.logistics.conflicts import Conflict

app = FastAPI(
    title="FloodWay simulation",
    version="1.0.0",
    responses={status: {"model": Error} for status in (401, 403, 404, 409, 422, 503)},
)


@app.exception_handler(StarletteHTTPException)
async def http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content=Error(
            code=HTTPStatus(exc.status_code).name.lower(), message=exc.detail
        ).model_dump(exclude_none=True),
        headers=exc.headers,
    )


@app.exception_handler(Conflict)
async def operation_conflict(request: Request, exc: Conflict) -> JSONResponse:
    return JSONResponse(
        status_code=409,
        content=Error(
            code="conflict", message=str(exc), reason=exc.reason
        ).model_dump(),
    )


@app.exception_handler(RequestValidationError)
async def invalid_request(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content=Error(code="invalid_input", message="Invalid request").model_dump(
            exclude_none=True
        ),
    )


@app.exception_handler(SQLAlchemyError)
async def storage_error(request: Request, exc: SQLAlchemyError) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        content=Error(code="unavailable", message="Storage unavailable").model_dump(
            exclude_none=True
        ),
    )


@app.get("/healthz")
def health() -> dict[str, str]:
    with engine().connect() as connection:
        connection.execute(
            text("SELECT PostGIS_Version(), version FROM scenario LIMIT 1")
        )
    return {"status": "ok"}


app.include_router(router)
app.include_router(field.router)
app.include_router(exposure.router)
app.include_router(timeline.router)


class AuditEvent(Contract):
    version: int
    actor: str
    occurred_at: datetime
    reason: str
    before_state: dict
    after_state: dict

    @computed_field
    @property
    def new_holds(self) -> list[str]:
        previous = set(self.before_state.get("holds", []))
        return sorted(set(self.after_state.get("holds", [])) - previous)


@app.get("/v1/audit")
def audit_log(
    actor: Annotated[Role, Depends(require(Action.AUDIT))],
) -> list[AuditEvent]:
    with engine().connect() as connection:
        rows = connection.execute(
            text("""SELECT version, actor, occurred_at, reason, before_state, after_state
                    FROM audit WHERE scenario_id='demo' ORDER BY version""")
        ).mappings()
        return [AuditEvent.model_validate(row) for row in rows]


if __name__ == "__main__":
    print(json.dumps(app.openapi(), sort_keys=True, indent=2))
