import json
from hashlib import sha256

import numpy as np
import pytest

from packages.research.compare import compare, load


def fixture(tmp_path):
    rows = []
    for i, s in enumerate(("train", "development", "test")):
        x = np.full((12, 12), -9.0 + i)
        wet = np.zeros_like(x)
        wet[2:8, 2:8] = 1
        dry = np.ones_like(x)
        dry[0, 0] = 255
        prior = np.zeros_like(x)
        prior[0, 1] = 1
        valid = np.ones_like(x)
        valid[0, 2] = 0
        path = tmp_path / f"{s}.npz"
        np.savez(
            path,
            reference=x,
            event=x - 14 * wet,
            dry_before=dry,
            wet_after=wet,
            permanent=prior,
            valid=valid,
        )
        rows.append(
            {
                "event": str(i),
                "split": s,
                "reference_date": "2018-01-01",
                "event_date": "2018-02-01",
                "dry_evidence": "fixture",
                "event_evidence": "fixture",
                "source": "synthetic",
                "file": path.name,
                "sha256": sha256(path.read_bytes()).hexdigest(),
            }
        )
    manifest = tmp_path / "samples.json"
    manifest.write_text(json.dumps(rows))
    return manifest, rows


def test_eligibility(tmp_path):
    path, rows = fixture(tmp_path)
    assert load(path)[0]["test"][0][-1].sum() == 141
    for field, value in [("event", "0"), ("dry_evidence", ""), ("sha256", "bad")]:
        path.write_text(json.dumps(rows[:-1] + [{**rows[-1], field: value}]))
        with pytest.raises(ValueError):
            load(path)


def test_training_smoke(tmp_path):
    pytest.importorskip("torch")
    result = compare(fixture(tmp_path)[0], tmp_path / "model.pt", epochs=1)
    assert result["baseline"]["valid"] == result["unet"]["valid"] == 141
    for method in ("baseline", "unet"):
        assert result[method]["tp"] + result[method]["fn"] == 36
