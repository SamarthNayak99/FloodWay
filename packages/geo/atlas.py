"""Generate compact Web Mercator map layers for the Kuttanad retrospective."""

import argparse
import json
from hashlib import sha256
from itertools import pairwise
from math import dist
from pathlib import Path

import networkx as nx
import numpy as np
import rasterio
from PIL import Image
from pyproj import Transformer
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject, transform_bounds
from shapely.geometry import LineString, box

from packages.earth.manifest import STUDY
from packages.geo.atlas_routing import write_network

WIDTH, HEIGHT = 1103, 1118
GRID = from_bounds(*transform_bounds(4326, 3857, *STUDY), WIDTH, HEIGHT)
OPTICAL_ID = "S2A_MSIL2A_20180129T051041_R019_T43PFL_20201014T094310"


def align(src, index, nearest=False):
    if src.crs != "EPSG:4326" or not np.allclose(src.bounds, STUDY, rtol=0, atol=1e-8):
        raise ValueError("Unexpected source grid")
    return reproject(
        source=src.read(index),
        destination=np.empty((HEIGHT, WIDTH), dtype=src.dtypes[index - 1]),
        src_transform=src.transform,
        src_crs=src.crs,
        dst_transform=GRID,
        dst_crs="EPSG:3857",
        resampling=Resampling.nearest if nearest else Resampling.bilinear,
    )[0]


def rasters(real, output, optical):
    metadata = {"bounds": STUDY, "image_crs": "EPSG:3857", "display_db": [-25, 0]}
    for name, date in [("before", "2018-07-28"), ("after", "2018-08-21")]:
        path = real / f"{date}-vv.tif"
        info = json.loads(path.with_suffix(".json").read_text())
        if sha256(path.read_bytes()).hexdigest() != info["sha256"]:
            raise ValueError("Changed radar source")
        metadata[name] = info
        with rasterio.open(path) as src:
            db = 10 * np.log10(np.maximum(align(src, 1), 1e-8))
            out = np.clip((db + 25) * 255 / 25, 0, 255).astype("uint8")
            image = Image.fromarray(out)
            image.putalpha(
                Image.fromarray(((align(src, 2, True) > 0) * 255).astype("uint8"))
            )
            image.save(output / f"{name}.png")
    with rasterio.open(real / "retrospective.tif") as src:
        labels = align(src, 1, True)
        info = json.loads(src.tags()["provenance"])
        if [x["sha256"] for x in info["inputs"][:2]] != [
            metadata[k]["sha256"] for k in ("before", "after")
        ]:
            raise ValueError("Retrospective uses different observations")
        metadata["water"] = {
            "inputs": info["inputs"],
            "description": "Candidate water only, VV <= -16 dB, drop >= 3 dB, prior water and unknown excluded. Retrospective only.",
        }
        pixels = np.zeros((HEIGHT, WIDTH, 4), dtype="uint8")
        pixels[labels == 1] = [0, 201, 255, 210]
        Image.fromarray(pixels).save(output / "water.png")
    if optical:
        digest = sha256(optical.read_bytes()).hexdigest()
        if digest != "a1966b8ceef3ac09ec014ac79666a42b43363020904b019b6797481531583ed5":
            raise ValueError("Expected the January 2018 Sentinel-2 visual crop")
        with rasterio.open(optical) as src:
            rgba = np.stack([align(src, i) for i in range(1, 5)], axis=-1)
            Image.fromarray(rgba).save(output / "optical.png")
        metadata["optical"] = {
            "date": "2018-01-29",
            "captured_at": "2018-01-29T05:10:41.026000Z",
            "product_id": OPTICAL_ID,
            "license": metadata["before"]["license"],
            "attribution": metadata["before"]["attribution"],
            "sha256": digest,
            "source": "https://planetarycomputer.microsoft.com/api/data/v1/item/crop/76.36,9.38,76.46,9.48.tif?collection=sentinel-2-l2a&item="
            + OPTICAL_ID
            + "&assets=visual",
        }
    return metadata


def line(points, **properties):
    return {
        "type": "Feature",
        "properties": {"verified": False, **properties},
        "geometry": {
            "type": "LineString",
            "coordinates": [[round(x, 6), round(y, 6)] for x, y in points],
        },
    }


def save_geo(path, features):
    path.write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "features": features,
                "attribution": "© OpenStreetMap contributors, ODbL 1.0",
                "license": "https://www.openstreetmap.org/copyright",
            },
            separators=(",", ":"),
        )
    )


def network(
    osm,
    output,
    radar,
    *,
    bounds=STUDY,
    projected_crs=32643,
    origin=(76.372, 9.43),
    destination=(76.45, 9.43),
):
    project = Transformer.from_crs(4326, projected_crs, always_xy=True).transform
    area = box(*bounds)
    raw = (osm / "merged.json").read_bytes()
    info = json.loads((osm / "provenance.json").read_text())
    if sha256(raw).hexdigest() != info["merged_sha256"]:
        raise ValueError("Changed OSM source")
    elements = json.loads(raw)["elements"]
    points = {p["id"]: (p["lon"], p["lat"]) for p in elements if p["type"] == "node"}
    graph = nx.DiGraph()
    roads = []
    for way in elements:
        t = way.get("tags", {})
        kind = t.get("highway", "")
        if way["type"] != "way" or kind.removesuffix("_link") not in {
            "trunk",
            "primary",
            "secondary",
            "tertiary",
            "residential",
            "service",
            "unclassified",
            "living_street",
            "motorway",
        }:
            continue
        ids = way["nodes"]
        shape = area.intersection(LineString([points[i] for i in ids]))
        for part in getattr(shape, "geoms", [shape]):
            if part.geom_type == "LineString" and part.length > 0.000002:
                roads.append(
                    line(
                        part.simplify(0.000015).coords,
                        highway=kind,
                        bridge=t.get("bridge", "no") != "no",
                    )
                )
        if any(
            t.get(k) in {"private", "no", "destination", "customers"}
            for k in ("access", "vehicle", "motor_vehicle", "hgv")
        ):
            continue
        direction = t.get(
            "oneway", "yes" if t.get("junction") == "roundabout" else "no"
        )
        if direction in {"reversible", "alternating"}:
            continue
        for a, b in pairwise(ids):
            if points[a] == points[b] or not area.contains(
                LineString([points[a], points[b]])
            ):
                continue
            length = dist(project(*points[a]), project(*points[b]))
            if direction != "-1":
                graph.add_edge(a, b, weight=length)
            if direction not in {"yes", "true", "1"}:
                graph.add_edge(b, a, weight=length)
    save_geo(output / "roads.geojson", roads)
    write_network(graph, points, radar, output / "network.json")
    # Choose connected illustrative endpoints without inventing off-road links.
    for node in list(graph):
        xy = project(*points[node])
        graph.add_edge("origin", node, weight=10 * dist(xy, project(*origin)))
        graph.add_edge(node, "goal", weight=10 * dist(xy, project(*destination)))
    route = nx.shortest_path(graph, "origin", "goal", weight="weight")[1:-1]
    if len(route) < 2:
        raise ValueError("No connected illustration")
    coords = [points[n] for n in route]
    length = round(nx.path_weight(graph, route, weight="weight"))
    feature = line(
        coords,
        length_m=length,
        label="Illustrative, unverified modern road geometry. Not for navigation.",
    )
    save_geo(output / "route.geojson", [feature])
    info["latest_element_timestamp"] = max(e.get("timestamp", "") for e in elements)
    info["description"] = (
        "Modern extract. No historical road status or truck suitability established."
    )
    return {
        "routing": True,
        "exposure_method": "grid-intersections" if radar is not None else "unavailable",
        "roads": info,
        "route": {
            "from": coords[0],
            "to": coords[-1],
            "length_m": length,
            "verified": False,
            "label": feature["properties"]["label"],
        },
    }


def build(real, osm, output, optical=None):
    output.mkdir(parents=True, exist_ok=True)
    metadata = {
        **rasters(real, output, optical),
        **network(osm, output, real / "retrospective.tif"),
    }
    (output / "manifest.json").write_text(
        json.dumps(metadata, indent=2, ensure_ascii=False) + "\n"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("real", "osm", "output"):
        parser.add_argument(key, type=Path)
    parser.add_argument(
        "--optical", type=Path, help=f"Visual RGBA crop of {OPTICAL_ID}"
    )
    build(**vars(parser.parse_args()))
