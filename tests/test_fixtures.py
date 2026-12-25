import json
from hashlib import sha256

import pytest

from data.district import district
from packages.earth.manifest import MANIFEST, ROOT, validate


def test_reproducible_drill():
    sample = district()
    assert sample == district(2018)
    assert sample["simulated"] and sample["clock"].endswith("Z")
    assert len(sample["requests"]) == 3
    assert sample["requests"][0]["kits"] == 80
    assert len(sample["vehicles"]) == 2
    assert sample["inventory"]["water_kits"] == 120
    edges = {e["id"]: e for e in sample["edges"]}
    assert len(edges) == len(sample["edges"])
    for path, minutes in [
        (("approach", "outbound", "short"), 18),
        (("approach", "detour"), 34),
    ]:
        position = "depot"
        for key in path:
            assert edges[key]["source"] == position
            position = edges[key]["target"]
        assert position == "shelter-1"
        assert sum(edges[key]["minutes"] for key in path) == minutes
    assert [k for k, e in edges.items() if e["source"] == "beyond"] == ["short"]


def test_study_gaps():
    manifest = json.loads(MANIFEST.read_text())
    assert validate(manifest) == {"reference": 1, "event": 1, "permanent": 0}
    manifest["inputs"].pop()
    with pytest.raises(ValueError, match="Missing"):
        validate(manifest)


def test_study_detects_changed_or_cropped_grid(tmp_path):
    manifest = json.loads(MANIFEST.read_text())
    item = manifest["inputs"][0]
    cropped = tmp_path / "crop.asc"
    cropped.write_bytes((ROOT / item["file"]).read_bytes().replace(b"76.36", b"76.37"))
    item["file"] = str(cropped)
    with pytest.raises(ValueError, match="checksum"):
        validate(manifest)
    item["sha256"] = sha256(cropped.read_bytes()).hexdigest()
    with pytest.raises(ValueError, match="coverage"):
        validate(manifest)
