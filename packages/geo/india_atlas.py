"""Build private regional map packs from pinned local sources.

Supply the approved Kuttanad pack and a cache directory containing one subdirectory
per optical-only region ID (optical.tif, a.osm
through d.osm in manifest order, gzip or plain map JSON). The OSM URLs are
mutable; retain original bytes and review new snapshots before changing hashes.
"""

import argparse
import gzip
import json
import re
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory

import numpy as np
import rasterio
from PIL import Image
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject, transform_bounds

from packages.earth.manifest import MANIFEST
from packages.geo.atlas import network
from packages.geo.atlas_routing import AtlasRouter

REGISTRY = MANIFEST.with_name("india.json")


def checked(path, item):
    if not all(item.get(k) for k in ("license", "source", "attribution", "sha256")):
        raise ValueError("Missing source provenance")
    with path.open("rb") as stream:
        source = gzip.open if stream.read(2) == b"\x1f\x8b" else open
    with source(path, "rb") as f:
        raw = f.read(20_000_001)
    if len(raw) > 20_000_000 or sha256(raw).hexdigest() != item["sha256"]:
        raise ValueError(f"Changed or oversized source: {path.name}")
    return raw


def merge(cache, work, inputs):
    elements = {}
    for letter, item in zip("abcd", inputs, strict=True):
        data = json.loads(checked(cache / f"{letter}.osm", item))
        bounds = [
            data["bounds"][key] for key in ("minlon", "minlat", "maxlon", "maxlat")
        ]
        if bounds != list(map(float, item["bbox"].split(","))):
            raise ValueError("OSM tile extent mismatch")
        for e in data["elements"]:
            key = e["type"], e["id"]
            if key in elements and elements[key] != e:
                raise ValueError("OSM snapshots disagree")
            elements[key] = e
    raw = json.dumps({"elements": list(elements.values())}).encode()
    (work / "merged.json").write_bytes(raw)
    (work / "provenance.json").write_text(
        json.dumps({"inputs": inputs, "merged_sha256": sha256(raw).hexdigest()})
    )


def optical(cache, output, region):
    bounds = region["bounds"]
    raw = checked(cache / "optical.tif", region["optical"])
    with rasterio.MemoryFile(raw) as tif, tif.open() as src:
        if (
            src.crs.to_epsg() != 4326
            or not np.allclose(src.bounds, bounds, atol=1e-8, rtol=0)
            or src.count != 4
            or not np.all(src.read(4) > 0)
        ):
            raise ValueError("Incomplete optical coverage")
        xy = transform_bounds(4326, 3857, *bounds)
        width = src.width
        height = round(width * (xy[3] - xy[1]) / (xy[2] - xy[0]))
        rgba = np.empty((4, height, width), dtype="uint8")
        reproject(
            source=src.read(),
            destination=rgba,
            src_transform=src.transform,
            src_crs=src.crs,
            dst_transform=from_bounds(*xy, width, height),
            dst_crs="EPSG:3857",
            resampling=Resampling.bilinear,
        )
        Image.fromarray(rgba.transpose(1, 2, 0)).save(output / "optical.png")


def build(kuttanad, cache, catalog):
    registry = json.loads(REGISTRY.read_text())
    index = []
    for region in registry["regions"]:
        header = {k: region[k] for k in ("id", "name", "state")}
        if not re.fullmatch(r"[a-z][a-z0-9-]{0,39}", region["id"]) or any(
            r["id"] == region["id"] for r in index
        ):
            raise ValueError("Invalid region identifier")
        if region["radar"] != (
            "retrospective" if region["id"] == "kuttanad" else "unknown"
        ):
            raise ValueError("Unexpected radar coverage")
        output = catalog / region["id"]
        if output.is_symlink() or (
            output.exists() and any(f.is_symlink() for f in output.iterdir())
        ):
            raise ValueError("Pack outputs cannot be symlinks")
        output.mkdir(parents=True, exist_ok=True)
        if region["id"] == "kuttanad":
            for filename, digest in region["approved_assets"].items():
                if (
                    Path(filename).name != filename
                    or sha256((kuttanad / filename).read_bytes()).hexdigest() != digest
                ):
                    raise ValueError("Changed Kuttanad pack")
            info = json.loads((kuttanad / "manifest.json").read_text())
            if (
                info["bounds"] != region["bounds"]
                or info["optical"] != region["optical"]
                or info["roads"]["inputs"] != region["roads"]
            ):
                raise ValueError("Unexpected Kuttanad pack")
            for f in (
                "before.png",
                "after.png",
                "water.png",
                "optical.png",
                "roads.geojson",
                "route.geojson",
                "network.json",
            ):
                copyfile(kuttanad / f, output / f)
        else:
            if any(
                (output / f).exists() for f in ("before.png", "after.png", "water.png")
            ):
                raise ValueError("Unverified radar assets in output")
            source = cache / region["id"]
            optical(source, output, region)
            with TemporaryDirectory() as directory:
                work = Path(directory)
                merge(source, work, region["roads"])
                info = network(
                    work,
                    output,
                    None,
                    **{
                        k: region[k]
                        for k in ("bounds", "projected_crs", "origin", "destination")
                    },
                )
            info.update(
                bounds=region["bounds"],
                image_crs="EPSG:3857",
                optical=region["optical"],
            )
        router = AtlasRouter.read(output / "network.json", bounds=region["bounds"])
        if region["radar"] == "unknown" and any(
            e["unknown"] != e["distance"] for _, _, e in router.graph.edges(data=True)
        ):
            raise ValueError("Missing radar coverage must remain unknown")
        info.update(**header, radar=region["radar"], operational=False)
        files = ["optical.png", "roads.geojson", "route.geojson", "network.json"]
        if region["radar"] == "retrospective":
            files.extend(["before.png", "after.png", "water.png"])
        info["asset_sha256"] = {
            name: sha256((output / name).read_bytes()).hexdigest() for name in files
        }
        info["dataset_version"] = sha256(
            json.dumps(info, sort_keys=True).encode()
        ).hexdigest()
        (output / "manifest.json").write_text(
            json.dumps(info, indent=2, ensure_ascii=False) + "\n"
        )
        index.append(header)
    (catalog / "catalog.json").write_text(
        json.dumps({"regions": index}, indent=2) + "\n"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("kuttanad", "cache", "catalog"):
        parser.add_argument(name, type=Path)
    build(**vars(parser.parse_args()))
