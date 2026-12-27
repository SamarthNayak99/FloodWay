"""Download bounded radar chips for retrospective analysis only."""

import argparse
import json
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import rasterio
from rasterio.windows import from_bounds

from packages.earth.manifest import MANIFEST, STUDY
from packages.earth.radar import export


def read_inputs(root: Path, *, offline: bool = False):
    """Validate and decode the pinned sources, optionally from local files only."""
    root.mkdir(parents=True, exist_ok=True)
    records = json.loads(MANIFEST.with_name("retrospective.json").read_text())
    observations = []
    grid = None
    for item, name in zip(
        records, ["2018-07-28-vv.tif", "2018-08-21-vv.tif", "jrc2017.tif"], strict=True
    ):
        if not all(
            item.get(key)
            for key in ("source", "sha256", "product_id", "license", "attribution")
        ):
            raise ValueError(f"{name}: missing input provenance")
        if name.startswith("2018") and (
            item.get("bbox") != STUDY
            or item.get("crs") != "EPSG:4326"
            or not item.get("captured_at", "").startswith(name[:10])
        ):
            raise ValueError(f"{name}: unexpected observation metadata")
        path = root / name
        if path.exists():
            raw = path.read_bytes()
        elif offline:
            raise FileNotFoundError(path)
        else:
            with urlopen(item["source"], timeout=60) as response:
                raw = response.read(20000001)
        if sha256(raw).hexdigest() != item["sha256"]:
            raise ValueError(f"{name}: input changed, review provenance")
        if not path.exists():
            path.write_bytes(raw)
        with rasterio.open(path) as src:
            if not src.crs or src.crs.to_epsg() != 4326:
                raise ValueError("Unexpected projection")
            if name.startswith("2018"):
                if (
                    not np.allclose(src.bounds, STUDY, rtol=0, atol=1e-8)
                    or list(src.shape) != item["shape"]
                ):
                    raise ValueError("Incomplete study coverage")
                if observations and grid != src.transform:
                    raise ValueError("Mismatched grids")
                grid = src.transform
                vv, mask = src.read()
                valid = (mask > 0) & np.isfinite(vv) & (vv > 0)
                if not valid.any():
                    raise ValueError("No radar coverage")
                observations.append(10 * np.log10(np.where(valid, vv, np.nan)))
            else:
                left, bottom, right, top = src.bounds
                if (
                    left > STUDY[0] + 1e-8
                    or bottom > STUDY[1] + 1e-8
                    or right < STUDY[2] - 1e-8
                    or top < STUDY[3] - 1e-8
                ):
                    raise ValueError("Incomplete prior-water coverage")
                prior = src.read(
                    1,
                    window=from_bounds(*STUDY, transform=src.transform),
                    out_shape=observations[0].shape,
                )
                if not np.isin(prior, [0, 1, 2, 3]).all():
                    raise ValueError("Unknown prior-water class")
                permanent = np.where(prior == 0, 255, prior == 3)
    return records, observations, permanent, grid


def acquire(root: Path):
    records, observations, permanent, grid = read_inputs(root)
    export(
        root / "retrospective.tif",
        *observations,
        permanent,
        transform=grid,
        crs="EPSG:4326",
        provenance={"operational": False, "inputs": records},
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    acquire(parser.parse_args().cache)
