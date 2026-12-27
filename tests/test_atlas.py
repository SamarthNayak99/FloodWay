"""No network access or historical imagery is required by these tests."""

import json
from hashlib import sha256

import numpy as np
import pytest
import rasterio
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from rasterio.transform import from_bounds

from infra.demo import install_optional_atlas
from packages.earth import acquire
from packages.earth.manifest import STUDY
from packages.geo.atlas import HEIGHT, WIDTH, build, network


def test_synthetic_pack_and_serving(tmp_path, monkeypatch):
    output = tmp_path / "atlas"
    build(None, None, output)
    api = FastAPI()
    monkeypatch.delenv("FLOODWAY_ATLAS_CATALOG", raising=False)
    monkeypatch.setenv("FLOODWAY_ATLAS_DIR", str(output))
    install_optional_atlas(api)
    client = TestClient(api)
    pack = client.get("/atlas-data/manifest.json").json()
    assert pack["fixture"] and not pack["operational"]
    assert pack["shape"] == [HEIGHT, WIDTH]
    assert pack["water"]["candidate_pixels"] > 0
    assert pack["water"]["unknown_pixels"] > 0
    assert pack["roads"]["verified"] is False
    assert "optical" not in pack and "route" not in pack
    for filename, checksum in pack["files"].items():
        response = client.get("/atlas-data/" + filename)
        assert response.status_code == 200
        assert sha256(response.content).hexdigest() == checksum
        if filename.endswith(".png"):
            with Image.open(output / filename) as image:
                assert image.size == (WIDTH, HEIGHT)
    # Only published layer names are accessible. Links cannot escape the pack.
    (output / "private.txt").write_text("internal")
    (output / "optical.png").symlink_to(output / "private.txt")
    for name in ["private.txt", "optical.png", "route.geojson"]:
        assert client.get("/atlas-data/" + name).status_code == 404
    with pytest.raises(ValueError, match="empty output"):
        build(None, None, output)


def test_invalid_optional_catalog_is_isolated(tmp_path, monkeypatch, caplog):
    api = FastAPI()
    api.add_api_route("/health", lambda: {"ok": True})
    (tmp_path / "manifest.json").write_text('{"fixture":true}')
    (tmp_path / "catalog.json").write_text('{"regions":[]}')
    monkeypatch.setenv("FLOODWAY_ATLAS_DIR", str(tmp_path))
    monkeypatch.setenv("FLOODWAY_ATLAS_CATALOG", str(tmp_path))
    install_optional_atlas(api)
    client = TestClient(api)
    assert "Atlas disabled" in caplog.text
    assert client.get("/health").json() == {"ok": True}
    assert client.get("/atlas-catalog").status_code == 404
    assert client.get("/atlas-data/manifest.json").status_code == 404


def test_external_inputs_are_never_fetched_by_builder(tmp_path, monkeypatch):
    monkeypatch.setattr(acquire, "urlopen", lambda *a, **k: pytest.fail("network"))
    output = tmp_path / "atlas"
    with pytest.raises(FileNotFoundError):
        build(tmp_path, tmp_path, output)
    (tmp_path / "2018-07-28-vv.tif").write_bytes(b"changed")
    with pytest.raises(ValueError, match="input changed"):
        build(tmp_path, tmp_path, output)
    assert not output.exists()


def write_roads(folder):
    nodes = [
        {"type": "node", "id": i, "lat": 9.43, "lon": x}
        for i, x in enumerate((76.372, 76.39, 76.45))
    ]
    way = {"type": "way", "nodes": [0, 1, 2], "tags": {"highway": "primary"}}
    raw = json.dumps({"elements": [*nodes, way]}).encode()
    (folder / "merged.json").write_bytes(raw)
    (folder / "provenance.json").write_text(
        json.dumps({"merged_sha256": sha256(raw).hexdigest()})
    )


def test_local_manifest_without_sidecars(tmp_path, monkeypatch):
    # Locally generated rasters exercise the historical reader, never external data.
    manifest = tmp_path / "retrospective.json"
    records = json.loads(acquire.MANIFEST.with_name(manifest.name).read_text())
    monkeypatch.setattr(acquire, "MANIFEST", manifest)
    for idx, filename in enumerate(
        ["2018-07-28-vv.tif", "2018-08-21-vv.tif", "jrc2017.tif"]
    ):
        path = tmp_path / filename
        with rasterio.open(
            path,
            "w",
            driver="GTiff",
            width=10,
            height=10,
            count=1 if idx == 2 else 2,
            transform=from_bounds(*STUDY, 10, 10),
            crs="EPSG:4326",
            dtype="float32",
        ) as dst:
            dst.write(np.full((10, 10), [0.1, 0.01, 1][idx], dtype="float32"), 1)
            if idx < 2:
                dst.write(np.ones((10, 10), dtype="float32"), 2)
                records[idx]["shape"] = [10, 10]
        records[idx]["sha256"] = sha256(path.read_bytes()).hexdigest()
    manifest.write_text(json.dumps(records))
    write_roads(tmp_path)
    output = tmp_path / "atlas"
    build(tmp_path, tmp_path, output)
    pack = json.loads((output / "manifest.json").read_text())
    assert pack["water"]["inputs"] == records
    assert pack["routing"] and pack["exposure_method"] == "grid-intersections"
    assert not pack["route"]["verified"] and (output / "route.geojson").is_file()
    assert (output / "network.json").is_file()
    assert not (output / "optical.png").exists()
    (tmp_path / "merged.json").write_bytes(b"edited")
    with pytest.raises(ValueError, match="Changed OSM"):
        network(tmp_path, output, None)
    with pytest.raises(ValueError, match="separate"):
        build(None, tmp_path, tmp_path / "mixed")
