"""Import a modern OSM JSON cache. No imported road starts verified."""

import json
from hashlib import sha256
from itertools import pairwise

from pyproj import Transformer
from shapely.geometry import LineString, box
from shapely.ops import transform

from packages.earth.manifest import STUDY

project = Transformer.from_crs(4326, 32643, always_xy=True).transform
area = box(*STUDY)


def extract(path, checksum):
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != checksum:
        raise ValueError("Changed extract")
    elements = json.loads(raw)["elements"]
    nodes = {p["id"]: (p["lon"], p["lat"]) for p in elements if p["type"] == "node"}
    segments = []
    for way in elements:
        tags = way.get("tags", {})
        if way["type"] != "way" or "highway" not in tags:
            continue
        direction = tags.get(
            "oneway", "yes" if tags.get("junction") == "roundabout" else "no"
        )
        for i, (u, v) in enumerate(pairwise(way["nodes"])):
            line = LineString([nodes[u], nodes[v]])
            if not area.intersects(line) or not line.length:
                continue
            length = transform(project, line).length
            for sign, a, b in (("f", u, v), ("r", v, u)):
                if (sign == "r" and direction in ("yes", "true", "1")) or (
                    sign == "f" and direction == "-1"
                ):
                    continue
                segments.append(
                    {
                        "id": f"osm-{way['id']}-{i}-{sign}",
                        "source": str(a),
                        "target": str(b),
                        "coordinates": [nodes[a], nodes[b]],
                        "length_m": length,
                        "minutes": length / 500,
                        "bridge": tags.get("bridge", "no") != "no",
                        "boundary": not area.contains(line)
                        or area.boundary.intersects(line),
                        "verified": False,
                        "tags": tags,
                    }
                )
    return sorted(segments, key=lambda e: e["id"])
