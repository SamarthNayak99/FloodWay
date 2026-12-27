"""Restrict the simulation's single driver credential to its assigned truck."""

import os
from io import BytesIO
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from PIL import Image, UnidentifiedImageError
from sqlalchemy import text

from apps.api.auth import identity
from apps.api.domain import District, Role
from apps.api.storage import engine
from apps.api.workflow import Identifier

router = APIRouter(prefix="/v1/photos")
LIMIT = 2 * 1024 * 1024


def truck_id() -> str:
    return os.environ.get("FLOODWAY_DRIVER_TRUCK", "truck-1")


def assigned(payload: dict) -> set:
    return {
        rid
        for rid, d in payload.get("deliveries", {}).items()
        if d["truck_id"] == truck_id()
        and (rid in payload["reservations"] or d["state"] in ("received", "partial"))
    }


def view(actor: Role, payload: dict, version: int) -> District:
    if actor == Role.DRIVER:
        ids = assigned(payload)
        payload = {
            **payload,
            # Follow-ups can belong to another driver. Do not pass links to
            # unassigned trips or a coordinator's reconciliation note.
            "requests": [
                {k: v for k, v in r.items() if k != "followup_of"}
                for r in payload["requests"]
                if r["id"] in ids
            ],
            "vehicles": [v for v in payload["vehicles"] if v["id"] == truck_id()],
            "inventory": {},
            "reservations": {
                k: v for k, v in payload["reservations"].items() if k in ids
            },
            "deliveries": {
                rid: {
                    k: v
                    for k, v in trip.items()
                    if k not in ("followup_id", "reconciliation")
                }
                for rid, trip in payload["deliveries"].items()
                if rid in ids
            },
        }
    return District.model_validate({**payload, "version": version})


def sanitize(data: bytes, content_type: str) -> bytes:
    try:
        with Image.open(BytesIO(data), formats=["JPEG", "PNG"]) as image:
            if (
                image.get_format_mimetype() != content_type
                or image.width * image.height > 4000000
            ):
                raise HTTPException(415, "Unsupported image")
            clean = image.convert("RGB")
            clean.info.clear()
            buffer = BytesIO()
            clean.save(buffer, "JPEG", quality=80)
            return buffer.getvalue()
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError):
        raise HTTPException(415, "Invalid image") from None


def authorize(conn, actor, rid, write=False):
    payload = conn.scalar(
        text("SELECT payload FROM scenario WHERE id='demo' FOR SHARE")
    )
    if not payload or not (
        (actor == Role.DRIVER and rid in assigned(payload))
        or (not write and actor == Role.COORDINATOR)
    ):
        raise HTTPException(403, "Not assigned")


def purge():
    with engine().begin() as conn:
        conn.execute(text("DELETE FROM photo WHERE expires_at<=now()"))


@router.post("/{request_id}/{key}")
async def upload(
    request_id: Identifier,
    key: Identifier,
    request: Request,
    actor: Annotated[Role, Depends(identity)],
) -> dict:
    with engine().begin() as conn:
        authorize(conn, actor, request_id, True)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > LIMIT:
            raise HTTPException(413, "Image too large")
        data.extend(chunk)
    image = sanitize(bytes(data), request.headers.get("content-type", ""))
    purge()
    with engine().begin() as conn:
        authorize(conn, actor, request_id, True)
        params = {"rid": request_id, "key": key, "image": image}
        conn.execute(
            text("""INSERT INTO photo(request_id,key,image) VALUES (:rid,:key,:image)
                           ON CONFLICT DO NOTHING"""),
            params,
        )
        if not conn.scalar(
            text("SELECT image=:image FROM photo WHERE request_id=:rid AND key=:key"),
            params,
        ):
            raise HTTPException(409, "Photo already exists")
    return {"key": key}


@router.get("/{request_id}/{key}")
def photo(
    request_id: Identifier, key: Identifier, actor: Annotated[Role, Depends(identity)]
) -> Response:
    purge()
    with engine().begin() as conn:
        authorize(conn, actor, request_id)
        image = conn.scalar(
            text(
                "SELECT image FROM photo WHERE request_id=:rid AND key=:key AND expires_at>now()"
            ),
            {"rid": request_id, "key": key},
        )
    if not image:
        raise HTTPException(404, "No photo")
    return Response(
        image, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"}
    )


if __name__ == "__main__":
    purge()
