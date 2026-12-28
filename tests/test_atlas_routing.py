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


@pytest.mark.parametrize(
    ("point", "message"),
    [
        ((76.38,), "coordinates"),
        ((76.38, 9.41, 12), "coordinates"),
        (("76.38", 9.41), "coordinates"),
        ((76.38, float("nan")), "coordinates"),
        ((True, 9.41), "coordinates"),
        ((76.38, float("inf")), "coordinates"),
        ((76.48, 9.41), "outside"),
    ],
)
def test_rejects_invalid_node_geometry(point, message):
    with pytest.raises(ValueError, match=message):
        AtlasRouter(
            {
                "points": {"1": point, "2": (76.39, 9.41)},
                "edges": [[1, 2, 1000, 0, 0, 0]],
            }
        )


@pytest.mark.parametrize(
    ("edge", "message"),
    [
        ([1, 2, 1000, 0, 0], "record"),
        ([1, 3, 1000, 0, 0, 0], "unknown node"),
        ([True, 2, 1000, 0, 0, 0], "node ID"),
        ([1, 1, 1000, 0, 0, 0], "zero-length"),
        ([1, 2, -1000, 0, 0, 0], "distance"),
        ([1, 2, 0, 0, 0, 0], "distance"),
        ([1, 2, 21_000_000, 0, 0, 0], "distance"),
        ([1, 2, float("inf"), 0, 0, 0], "metrics"),
        ([1, 2, 1000, float("nan"), 0, 0], "metrics"),
        ([1, 2, 1000, 10**400, 0, 0], "metrics"),
        ([1, 2, 1000, -1, 0, 5], "exposure"),
        ([1, 2, 1000, 800, 200, 1], "exposure"),
        ([1, 2, 1000, 1e308, 1e308, 1e308], "exposure"),
    ],
)
def test_rejects_invalid_edge_records(edge, message):
    with pytest.raises(ValueError, match=message):
        AtlasRouter({"points": {1: (76.38, 9.41), 2: (76.39, 9.41)}, "edges": [edge]})


def test_rejects_aliased_ids_and_coincident_distinct_nodes():
    point = (76.38, 9.41)
    with pytest.raises(ValueError, match="Duplicate road node ID"):
        AtlasRouter(
            {"points": {"1": point, 1: point}, "edges": [[1, 1, 1000, 0, 0, 0]]}
        )
    with pytest.raises(ValueError, match="zero-length"):
        AtlasRouter({"points": {1: point, 2: point}, "edges": [[1, 2, 1000, 0, 0, 0]]})


def test_identical_edges_deduplicate_but_conflicting_edges_never_override():
    a, b = (76.38, 9.41), (76.39, 9.41)
    points = {"1": a, "2": b}
    flooded = [1, 2, 1000, 200, 0, 0]
    clear = [1, 2, 1000, 0, 0, 0]
    router = AtlasRouter(
        {"points": points, "edges": [flooded, list(flooded), [2, 1, 1000, 0, 0, 0]]}
    )
    assert router.graph.number_of_edges() == 2
    assert router.route(a, b)["screened"] is None
    assert router.route(b, a)["screened"]["distance_m"] == 1000
    for conflicting in ([flooded, clear], [clear, flooded]):
        with pytest.raises(
            ValueError, match="Conflicting duplicate directed road edge"
        ):
            AtlasRouter({"points": points, "edges": conflicting})


def example_network():
    return {
        "points": {
            1: (76.38, 9.41),
            2: (76.39, 9.41),
            3: (76.4, 9.41),
            4: (76.39, 9.42),
        },
        "edges": [
            [1, 2, 1100, 20, 100, 0],
            [2, 3, 1100, 0, 0, 40],
            [1, 4, 1600, 0, 0, 0],
            [4, 3, 1600, 0, 0, 0],
        ],
    }


def test_cutoff_constrains_both_paths_and_preserves_direction():
    graph = example_network()
    router = AtlasRouter(graph)
    origin, destination = graph["points"][1], graph["points"][3]
    with pytest.raises(ValueError, match="distance limit"):
        router.route(origin, destination, max_distance_m=2199)
    exact = router.route(origin, destination, max_distance_m=2200)
    assert exact["shortest"]["distance_m"] == 2200
    assert exact["screened"] is None
    full = router.route(origin, destination, max_distance_m=3200)
    assert full == router.route(origin, destination)
    with pytest.raises(ValueError, match="distance limit"):
        router.route(destination, origin, max_distance_m=3200)


def test_segment_breakdown_and_cached_paths_are_independent():
    graph = example_network()
    router = AtlasRouter(graph)
    origin, destination = graph["points"][1], graph["points"][3]
    original = router.route(origin, destination)
    assert "segments" not in original["shortest"]
    original["shortest"]["coordinates"].clear()
    detailed = router.route((76.3801, 9.41), destination, include_evidence=True)
    assert detailed["origin_offset_m"] > 0
    assert router._path.cache_info().hits == 2
    for option in ("shortest", "screened"):
        path = detailed[option]
        assert len(path["segments"]) == len(path["coordinates"]) - 1 == 2
        for key in ("distance_m", "flood_m", "prior_m", "unknown_m"):
            assert sum(edge[key] for edge in path["segments"]) == path[key]
    assert detailed["shortest"]["segments"][0]["flood_m"] == 20
    assert detailed["shortest"]["segments"][1]["unknown_m"] == 40
    with pytest.raises(ValueError, match="within 5 m"):
        router.route((76.3801, 9.41), destination, max_snap_m=5)


@pytest.mark.parametrize("limit", ["MAX_NETWORK_EDGES", "MAX_NETWORK_NODES"])
def test_graph_limits(monkeypatch, limit):
    monkeypatch.setattr("packages.geo.atlas_routing." + limit, 3)
    with pytest.raises(ValueError, match="graph size"):
        AtlasRouter(example_network())


def test_limit_geometry_without_silently_truncating(monkeypatch):
    monkeypatch.setattr("packages.geo.atlas_routing.MAX_ROUTE_POINTS", 2)
    graph = example_network()
    router = AtlasRouter(graph)
    with pytest.raises(ValueError, match="closer points"):
        router.route(graph["points"][1], graph["points"][3])
