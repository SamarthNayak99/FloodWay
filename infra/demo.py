"""Loopback-only deployment of the prebuilt console and API."""

import json
import logging
import os
from collections import Counter
from pathlib import Path
from time import perf_counter
from typing import Annotated

import uvicorn
from alembic import command
from alembic.config import Config
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from apps.api.auth import identity
from apps.api.domain import Role
from apps.api.main import app
from apps.api.seed import seed
from apps.api.storage import engine
from packages.geo.atlas_routing import AtlasRouter

console = Path(__file__).resolve().parents[1] / "apps/console/dist"


def build() -> FastAPI:
    if not (console / "index.html").is_file():
        raise RuntimeError("Build apps/console first")
    if not os.getenv("FLOODWAY_TOKENS"):
        raise RuntimeError("Configure simulation credentials")
    command.upgrade(Config("db/alembic.ini"), "head")
    with engine().begin() as conn:
        seed(conn)
    counts: Counter[int] = Counter()

    @app.middleware("http")
    async def telemetry(request: Request, call_next):
        start = perf_counter()
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
            return response
        finally:
            counts[status] += 1
            logging.getLogger("uvicorn.error").info(
                json.dumps(
                    {
                        "status": status,
                        "count": counts[status],
                        "route": getattr(request.scope.get("route"), "path", "static"),
                        "duration_ms": round((perf_counter() - start) * 1000, 2),
                    }
                )
            )

    atlas = os.getenv("FLOODWAY_ATLAS_DIR")
    if atlas:
        directory = Path(atlas).resolve()
        files = {
            "manifest.json",
            "optical.png",
            "before.png",
            "after.png",
            "water.png",
            "roads.geojson",
            "route.geojson",
        }

        routing_pack = directory / "network.json"
        if routing_pack.is_file() and routing_pack.resolve() == routing_pack:
            router = AtlasRouter.read(routing_pack)

            @app.get("/atlas-route", include_in_schema=False)
            def atlas_route(
                actor: Annotated[Role, Depends(identity)],
                start_lon: Annotated[float, Query(ge=-180, le=180)],
                start_lat: Annotated[float, Query(ge=-90, le=90)],
                end_lon: Annotated[float, Query(ge=-180, le=180)],
                end_lat: Annotated[float, Query(ge=-90, le=90)],
            ) -> dict:
                try:
                    return router.route((start_lon, start_lat), (end_lon, end_lat))
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from exc

        @app.get("/atlas-data/{name}", include_in_schema=False)
        def atlas_asset(name: str) -> FileResponse:
            if name not in files:
                raise HTTPException(404)
            file = (directory / name).resolve()
            if file != directory / name or not file.is_file():
                raise HTTPException(404)
            return FileResponse(file)

    app.mount("/", StaticFiles(directory=console, html=True))
    return app


if __name__ == "__main__":
    uvicorn.run(build(), host="127.0.0.1", port=8000, access_log=False)
