import gzip
import json
from hashlib import sha256

import networkx as nx
import pytest

from packages.geo.atlas import network
from packages.geo.atlas_routing import AtlasRouter
from packages.geo.india_atlas import REGISTRY, checked, merge


def test_region_sources():
    data = json.loads(REGISTRY.read_text())
    assert data["version"] == 1
    assert {r["id"]: r["radar"] for r in data["regions"]} == {
        "kuttanad": "retrospective",
        "guwahati": "unknown",
        "chennai": "unknown",
    }
    for region in data["regions"]:
        for item in [region["optical"], *region["roads"]]:
            assert len(bytes.fromhex(item["sha256"])) == 32
            assert item["source"].startswith("https://")
            assert item["license"] and item["attribution"]


def test_changed_input_and_missing_attribution(tmp_path):
    path = tmp_path / "a.osm"
    path.write_bytes(gzip.compress(b"changed"))
    item = {"source": "test", "license": "test", "sha256": "0" * 64}
    with pytest.raises(ValueError, match="provenance"):
        checked(path, item)
    with pytest.raises(ValueError, match="Changed"):
        checked(path, {**item, "attribution": "fixture"})


def test_directed_unknown_pack_from_local_tiles(tmp_path):
    bounds = [91.68, 26.12, 91.77, 26.20]
    origin = [91.70, 26.14]
    destination = [91.75, 26.16]
    nodes = [
        {"type": "node", "id": i, "lon": lon, "lat": lat}
        for i, (lon, lat) in enumerate([origin, destination, [92, 26]])
    ]
    way = {
        "type": "way",
        "id": 9,
        "nodes": [0, 1, 2],
        "tags": {"highway": "primary", "oneway": "yes"},
    }
    raw = json.dumps(
        {
            "elements": [*nodes, way],
            "bounds": dict(
                zip(("minlon", "minlat", "maxlon", "maxlat"), bounds, strict=True)
            ),
        }
    ).encode()
    for letter in "abcd":
        (tmp_path / f"{letter}.osm").write_bytes(gzip.compress(raw))
    item = {
        "bbox": ",".join(map(str, bounds)),
        "source": "fixture",
        "attribution": "fixture",
        "license": "fixture",
        "sha256": sha256(raw).hexdigest(),
    }
    merge(tmp_path, tmp_path, [item] * 4)
    result = network(
        tmp_path,
        tmp_path,
        None,
        bounds=bounds,
        projected_crs=32646,
        origin=origin,
        destination=destination,
    )
    assert result["route"]["verified"] is False
    router = AtlasRouter.read(tmp_path / "network.json", bounds=bounds)
    assert set(router.graph) == {0, 1}
    assert not nx.has_path(router.graph, 1, 0)
    edge = router.graph[0][1]
    assert edge["unknown"] == edge["distance"] > 0
    assert edge["flood"] == edge["prior"] == 0


@pytest.mark.parametrize("mutation", ["wrong-region", "missing-coverage", "ok"])
def test_optical_grid_and_alpha_gate(tmp_path, mutation):
    import numpy as np
    import rasterio
    from rasterio.transform import from_bounds

    from packages.geo.india_atlas import optical

    _, north_east, south = json.loads(REGISTRY.read_text())["regions"]
    bounds = (north_east if mutation == "wrong-region" else south)["bounds"]
    source = tmp_path / "optical.tif"
    pixels = np.full((4, 8, 8), 255, dtype="uint8")
    if mutation == "missing-coverage":
        pixels[3, 3, 4] = 0
    with rasterio.open(
        source,
        "w",
        driver="GTiff",
        width=8,
        height=8,
        count=4,
        crs="EPSG:4326",
        transform=from_bounds(*bounds, 8, 8),
        dtype="uint8",
    ) as dst:
        dst.write(pixels)
    south["optical"]["sha256"] = sha256(source.read_bytes()).hexdigest()
    if mutation == "ok":
        optical(tmp_path, tmp_path, south)
        assert (tmp_path / "optical.png").is_file()
    else:
        with pytest.raises(ValueError, match="coverage"):
            optical(tmp_path, tmp_path, south)
        assert not (tmp_path / "optical.png").exists()
