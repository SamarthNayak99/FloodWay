"""Screen aligned calibrated VV observations. No output represents road clearance."""

import argparse
import json
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_bounds

from packages.earth.manifest import MANIFEST, ROOT, STUDY, validate

UNKNOWN, PRIOR = 255, 2


def smooth(values):
    windows = np.lib.stride_tricks.sliding_window_view(
        np.pad(values.astype(float), 1, mode="edge"), (3, 3)
    )
    usable = np.isfinite(windows)
    count = usable.sum(axis=(-2, -1))
    mean = np.where(usable, windows, 0).sum(axis=(-2, -1)) / np.maximum(count, 1)
    return np.where(np.isfinite(values), mean, np.nan)


def screen(reference, event, permanent, threshold=-16, drop=3):
    if (
        reference.ndim != 2
        or reference.shape != event.shape
        or reference.shape != permanent.shape
    ):
        raise ValueError("Unaligned grids")
    before, after = smooth(reference), smooth(event)
    valid = np.isfinite(before) & np.isfinite(after) & np.isin(permanent, [0, 1])
    water = (after <= threshold) & (before - after >= drop)
    return np.where(valid, np.where(permanent == 1, PRIOR, water), UNKNOWN).astype(
        "uint8"
    )


def export(path, reference, event, permanent, *, transform, crs, provenance):
    result = screen(reference, event, permanent)
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        width=result.shape[1],
        height=result.shape[0],
        count=1,
        dtype="uint8",
        nodata=UNKNOWN,
        crs=crs,
        transform=transform,
        compress="deflate",
    ) as dst:
        dst.write(result, 1)
        dst.update_tags(
            provenance=json.dumps(provenance, sort_keys=True),
            smoothing="3x3 mean dB, replicate border",
            threshold_db="-16",
            drop_db="3",
            classes="0 no signal, 1 candidate, 2 permanent, 255 unknown",
        )


def fixture(output: Path):
    manifest = json.loads(MANIFEST.read_text())
    validate(manifest)
    arrays = {}
    for item in manifest["inputs"]:
        with rasterio.open(ROOT / item["file"]) as src:
            arrays[item["role"]] = src.read(1, masked=True).astype(float).filled(np.nan)
    export(
        output,
        **arrays,
        transform=from_bounds(*STUDY, 10, 10),
        crs="EPSG:4326",
        provenance=manifest,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    fixture(parser.parse_args().output)
