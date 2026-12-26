"""Loopback-only deployment of the prebuilt console and API."""

import json
import logging
import os
import re
from collections import Counter
from hashlib import sha256
from pathlib import Path
from time import perf_counter
from typing import Annotated

import uvicorn
from alembic import command
from alembic.config import Config
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from apps.api.auth import identity
from apps.api.domain import Role
from apps.api.main import app
from apps.api.seed import seed
from apps.api.storage import engine
from packages.geo.atlas_routing import AtlasRouter

console = Path(__file__).resolve().parents[1] / "apps/console/dist"


ASSETS = {
    "manifest.json",
    "optical.png",
    "before.png",
    "after.png",
    "water.png",
    "roads.geojson",
    "route.geojson",
}


def regular(path: Path) -> bool:
    return path.is_file() and path.resolve() == path


def atlas_file(directory: Path, name: str) -> FileResponse:
    if name not in ASSETS or not regular(directory / name):
        raise HTTPException(404, "Atlas asset unavailable")
    return FileResponse(directory / name)


def read_router(directory: Path) -> AtlasRouter | None:
    path = directory / "network.json"
    if not regular(path):
        return None
    manifest = directory / "manifest.json"
    if not regular(manifest):
        raise ValueError("Missing atlas manifest")
    return AtlasRouter.read(path, bounds=json.loads(manifest.read_text())["bounds"])


def checked_pack(
    directory: Path, entry: dict
) -> tuple[str, dict[str, bytes], AtlasRouter]:
    """Pin one complete dataset at startup, including the bytes used to build the graph."""
    assets = {"manifest.json": (directory / "manifest.json").read_bytes()}
    info = json.loads(assets["manifest.json"])
    version = info.pop("dataset_version", None)
    if any(info.get(key) != entry[key] for key in ("id", "name", "state")):
        raise ValueError("Region does not match catalog")
    if version != sha256(json.dumps(info, sort_keys=True).encode()).hexdigest():
        raise ValueError("Invalid dataset version")
    expected = {"optical.png", "roads.geojson", "route.geojson", "network.json"}
    if info.get("radar") == "retrospective":
        expected.update({"before.png", "after.png", "water.png"})
    elif info.get("radar") != "unknown":
        raise ValueError("Unsupported radar coverage")
    if (
        info.get("operational") is not False
        or set(info.get("asset_sha256", {})) != expected
    ):
        raise ValueError("Invalid regional asset set")
    for name, digest in info["asset_sha256"].items():
        path = directory / name
        if not regular(path):
            raise ValueError("Missing regional asset")
        data = path.read_bytes()
        if sha256(data).hexdigest() != digest:
            raise ValueError("Changed regional asset")
        assets[name] = data
    router = AtlasRouter(json.loads(assets.pop("network.json")), bounds=info["bounds"])
    if info["radar"] == "unknown" and any(
        edge["distance"] != edge["unknown"]
        for _, _, edge in router.graph.edges(data=True)
    ):
        raise ValueError("Missing radar must remain unknown")
    return version, assets, router


def configure_atlas(service: FastAPI) -> None:
    legacy = os.getenv("FLOODWAY_ATLAS_DIR")
    catalog = os.getenv("FLOODWAY_ATLAS_CATALOG")
    if not (legacy or catalog):
        return
    assets: dict[str, dict[str, bytes]] = {}
    versions: dict[str, str] = {}
    routers: dict[str | None, AtlasRouter] = {}
    if legacy:
        old = Path(legacy).resolve()

        @service.get("/atlas-data/{name}", include_in_schema=False)
        def legacy_asset(name: str) -> FileResponse:
            return atlas_file(old, name)

        if not catalog and (router := read_router(old)):
            routers[None] = router
    if catalog:
        root = Path(catalog).resolve()
        if not regular(root / "catalog.json"):
            raise ValueError("Missing atlas catalog")
        regions = []
        for entry in json.loads((root / "catalog.json").read_text())["regions"]:
            key = entry["id"]
            if not re.fullmatch("[a-z0-9][a-z0-9_-]{0,63}", key) or key in assets:
                raise ValueError("Invalid or duplicate region")
            folder = root / key
            if not regular(folder / "manifest.json"):
                raise ValueError("Missing region manifest")
            versions[key], assets[key], routers[key] = checked_pack(folder, entry)
            regions.append({field: entry[field] for field in ("id", "name", "state")})

        @service.get("/atlas-catalog", include_in_schema=False)
        def atlas_catalog() -> dict:
            return {"regions": regions}

        @service.get("/atlas-data/{region}/{name}", include_in_schema=False)
        def atlas_asset(region: str, name: str, v: str | None = None) -> Response:
            if name not in assets.get(region, {}):
                raise HTTPException(404, "Unknown region asset")
            if v is not None and v != versions[region]:
                raise HTTPException(409, "Atlas version changed")
            mime = {
                ".json": "application/json",
                ".geojson": "application/geo+json",
                ".png": "image/png",
            }
            return Response(
                assets[region][name],
                media_type=mime[Path(name).suffix],
                headers={
                    "X-Dataset-Version": versions[region],
                    "Cache-Control": "private, max-age=86400, immutable"
                    if v
                    else "no-store",
                },
            )

    @service.get("/atlas-route", include_in_schema=False)
    def atlas_route(
        actor: Annotated[Role, Depends(identity)],
        start_lon: Annotated[float, Query(ge=-180, le=180)],
        start_lat: Annotated[float, Query(ge=-90, le=90)],
        end_lon: Annotated[float, Query(ge=-180, le=180)],
        end_lat: Annotated[float, Query(ge=-90, le=90)],
        region: str | None = None,
    ) -> dict:
        if catalog and region is None:
            raise HTTPException(422, "Select an atlas region")
        if region not in routers:
            raise HTTPException(404, "No routing network for this region")
        try:
            result = routers[region].route((start_lon, start_lat), (end_lon, end_lat))
            if region is not None:
                result.update(region=region, dataset_version=versions[region])
            return result
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc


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

    configure_atlas(app)
    app.mount("/", StaticFiles(directory=console, html=True))
    return app


if __name__ == "__main__":
    uvicorn.run(build(), host="127.0.0.1", port=8000, access_log=False)
