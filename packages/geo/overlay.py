"""Fictional geometry and conservative road exposure screening."""

import json
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory

import rasterio
from rasterio.features import shapes
from shapely.geometry import LineString, shape

from packages.earth.manifest import MANIFEST
from packages.earth.radar import fixture

VIA = {"detour": [[76.41, 9.40], [76.445, 9.40]], "service": [[76.385, 9.45]]}


def observation_times(inputs: list[dict]) -> tuple[str, str]:
    event = next(item for item in inputs if item["role"] == "event")
    # A derived layer cannot exist before all three inputs were available.
    available = max(
        (item["available_at"] for item in inputs), key=datetime.fromisoformat
    )
    return event["captured_at"], available


CAPTURED, AVAILABLE = observation_times(json.loads(MANIFEST.read_text())["inputs"])


def paths(payload):
    points = {p["id"]: [p["lon"], p["lat"]] for p in payload["locations"]}
    return {
        e["id"]: [points[e["source"]], *VIA.get(e["id"], []), points[e["target"]]]
        for e in payload["edges"]
    }


@lru_cache(maxsize=1)
def layer():
    with TemporaryDirectory() as work:
        path = Path(work) / "screen.tif"
        fixture(path)
        with rasterio.open(path) as src:
            return [
                {"geometry": geo, "class": int(value)}
                for geo, value in shapes(src.read(1), transform=src.transform)
                if value
            ]


def exposure(payload):
    if datetime.fromisoformat(payload["clock"]) < datetime.fromisoformat(AVAILABLE):
        return None
    lines = paths(payload)
    signals = []
    for edge in payload["edges"]:
        line = LineString(lines[edge["id"]])
        hits = {
            cell["class"]
            for cell in layer()
            if line.intersection(shape(cell["geometry"])).length > 0
        }
        if not hits:
            continue
        reason = (
            "missing coverage"
            if 255 in hits
            else "candidate water"
            if 1 in hits
            else "prior water"
        )
        if edge["bridge"]:
            reason = "bridge deck inspection"
        signals.append(
            {
                "edge": edge["id"],
                "reason": reason,
                "warning": reason == "candidate water",
            }
        )
    return {
        "available_at": AVAILABLE,
        "captured_at": CAPTURED,
        "source": "Synthetic VV change, 0.01 degree grid",
        "cells": layer(),
        "signals": signals,
    }
