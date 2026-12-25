"""Validate the synthetic study inputs independently of external catalogs."""

import json
from datetime import datetime
from hashlib import sha256
from math import isclose
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "data/manifests/kuttanad.json"
STUDY = [76.36, 9.38, 76.46, 9.48]


def validate(manifest: dict, root: Path = ROOT) -> dict[str, int]:
    """Check exact grid alignment and return pixel gaps per observation."""
    if (
        manifest["bbox"] != STUDY
        or manifest["crs"] != "EPSG:4326"
        or manifest["simulated"] is not True
    ):
        raise ValueError("Unknown study geometry or dataset")
    inputs = manifest["inputs"]
    if sorted(item["role"] for item in inputs) != ["event", "permanent", "reference"]:
        raise ValueError("Missing or duplicated study input")
    gaps = {}
    for item in inputs:
        role = item["role"]
        if not all(
            item.get(k)
            for k in ("source", "product_id", "version", "license", "attribution")
        ):
            raise ValueError(f"{role}: incomplete provenance")
        capture, available = (
            datetime.fromisoformat(item[k]) for k in ("captured_at", "available_at")
        )
        if not capture.tzinfo or not available.tzinfo or available < capture:
            raise ValueError(f"{role}: invalid observation time")
        raw = (root / item["file"]).read_bytes()
        if sha256(raw).hexdigest() != item["sha256"]:
            raise ValueError(f"{role}: checksum mismatch")
        lines = raw.decode("ascii").splitlines()
        header = dict(line.split() for line in lines[:6])
        x, y, step = (float(header[k]) for k in ("xllcorner", "yllcorner", "cellsize"))
        w, h = int(header["ncols"]), int(header["nrows"])
        bounds = [x, y, x + step * w, y + step * h]
        rows = [list(map(int, line.split())) for line in lines[6:]]
        if (
            item["bbox"] != STUDY
            or item["crs"] != manifest["crs"]
            or not all(
                isclose(a, b, rel_tol=0, abs_tol=1e-9) for a, b in zip(bounds, STUDY)
            )
            or step != item["resolution_degrees"]
            or step != 0.01
            or len(rows) != h
            or any(len(row) != w for row in rows)
        ):
            raise ValueError(f"{role}: incomplete or misaligned study coverage")
        nodata = int(header["NODATA_value"])
        gaps[role] = sum(row.count(nodata) for row in rows)
        if gaps[role] == w * h:
            raise ValueError(f"{role}: no valid pixels")
    return gaps


if __name__ == "__main__":
    print("Synthetic study missing pixels", validate(json.loads(MANIFEST.read_text())))
