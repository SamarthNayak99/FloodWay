import json

import networkx as nx
import numpy as np
import pytest
import rasterio
from rasterio.transform import from_bounds

from packages.geo.atlas_routing import AtlasRouter, write_network


def test_direction_distance_and_radar_screening():
    a, b, c, d = (76.38, 9.41), (76.39, 9.41), (76.40, 9.41), (76.39, 9.42)
    router = AtlasRouter(
        {
            "points": dict(enumerate((a, b, c, d))),
            "edges": [
                [0, 1, 1100, 125, 0, 0],
                [1, 2, 1100, 0, 0, 40],
                [0, 3, 1560, 0, 0, 0],
                [3, 2, 1560, 0, 0, 0],
            ],
        }
    )
    result = router.route(a, c)
    assert result["shortest"]["coordinates"] == [a, b, c]
    assert result["shortest"]["distance_m"] == 2200
    assert result["shortest"]["flood_m"] == 125
    assert result["shortest"]["unknown_m"] == 40
    assert result["screened"]["coordinates"] == [a, d, c]
    assert result["screened"]["distance_m"] == 3120
    assert result["origin_offset_m"] == 0
    with pytest.raises(ValueError, match="No directed road path"):
        router.route(c, a)
    with pytest.raises(ValueError, match="250 m"):
        router.route((76.45, 9.46), c)


def test_raster_sampling_preserves_prior_and_unknown(tmp_path):
    raster, network = tmp_path / "flood.tif", tmp_path / "graph.json"
    with rasterio.open(
        raster,
        "w",
        driver="GTiff",
        width=4,
        height=1,
        crs="EPSG:4326",
        transform=from_bounds(76.38, 9.40, 76.42, 9.42, 4, 1),
        count=1,
        dtype="uint8",
    ) as dataset:
        dataset.write(np.array([[0, 1, 2, 255]], dtype="uint8"), 1)
    a, b = (76.381, 9.41), (76.419, 9.41)
    graph = nx.DiGraph([(1, 2)])
    write_network(graph, {1: a, 2: b}, raster, network)
    router = AtlasRouter(json.loads(network.read_text()))
    result = router.route(a, b)
    shortest = result["shortest"]
    assert 4000 < shortest["distance_m"] < 4300
    assert shortest["flood_m"] > 1000 and shortest["prior_m"] > 1000
    assert shortest["unknown_m"] > 900
    assert result["screened"] is None


def test_positive_submetre_and_same_node():
    a, b = (76.38, 9.41), (76.39, 9.41)
    router = AtlasRouter(
        {"points": {1: a, 2: b}, "edges": [[1, 2, 1100, 0.01, 0.1, 0.25]]}
    )
    route = router.route(a, b)
    assert route["screened"] is None
    assert route["shortest"]["unknown_m"] == 0.25
    assert route["shortest"]["flood_m"] == 0.01
    with pytest.raises(ValueError, match="different"):
        router.route(a, a)


def test_index_matches_full_geodesic_search():
    from packages.geo.atlas_routing import GEOD

    rng = np.random.default_rng(2025)
    points = rng.uniform([91.68, 26.12], [91.77, 26.20], size=(600, 2))
    dataset = {
        "points": dict(enumerate(points)),
        "edges": [[i, i + 1, 20, 0, 0, 0] for i in range(len(points) - 1)],
    }
    router = AtlasRouter(dataset, bounds=[91.68, 26.12, 91.77, 26.20])
    for lon, lat in rng.uniform([91.68, 26.12], [91.77, 26.20], size=(100, 2)):
        _, _, dist = GEOD.inv(
            np.full(len(points), lon), np.full(len(points), lat), *points.T
        )
        if min(dist) > 250:
            with pytest.raises(ValueError, match="250 m"):
                router.snap((lon, lat))
        else:
            assert router.snap((lon, lat)) == (int(np.argmin(dist)), round(min(dist)))
