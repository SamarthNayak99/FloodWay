"""Distance and retrospective radar exposure along a directed OSM network."""

import itertools
import json
from math import ceil
from pathlib import Path

import networkx as nx
import numpy as np
import rasterio
from pyproj import Geod

from packages.earth.manifest import STUDY

GEOD = Geod(ellps="WGS84")
SAMPLE_METRES = 8
MAX_SNAP_METRES = 250


def write_network(graph, points, raster: Path, destination: Path):
    """Store OSM topology and approximate evidence length for each directed edge."""
    with rasterio.open(raster) as src:
        if src.crs.to_epsg() != 4326:
            raise ValueError("Expected WGS84 radar grid")
        pixels = src.read(1)
        inverse = ~src.transform

    edges = []
    classified = {}
    for start, end in graph.edges:
        key = tuple(sorted((start, end)))
        if key not in classified:
            lon1, lat1 = points[start]
            lon2, lat2 = points[end]
            _, _, length = GEOD.inv(lon1, lat1, lon2, lat2)
            if length <= 0:
                continue
            steps = max(1, ceil(length / SAMPLE_METRES))
            fraction = (np.arange(steps) + 0.5) / steps
            col, row = inverse @ (
                lon1 + (lon2 - lon1) * fraction,
                lat1 + (lat2 - lat1) * fraction,
            )
            col, row = np.floor(col).astype(int), np.floor(row).astype(int)
            inside = (
                (row >= 0)
                & (row < pixels.shape[0])
                & (col >= 0)
                & (col < pixels.shape[1])
            )
            samples = np.full(steps, 255, dtype=np.uint8)
            samples[inside] = pixels[row[inside], col[inside]]
            classified[key] = [
                length,
                length * int(np.count_nonzero(samples == 1)) / steps,
                length * int(np.count_nonzero(samples == 2)) / steps,
                length * int(np.count_nonzero(~np.isin(samples, [0, 1, 2]))) / steps,
            ]
        edges.append([start, end, *classified[key]])
    destination.write_text(
        json.dumps(
            {"points": {n: points[n] for n in graph}, "edges": edges},
            separators=(",", ":"),
        )
    )


class AtlasRouter:
    def __init__(self, dataset: dict):
        self.graph = nx.DiGraph()
        self.points = {
            int(node): tuple(point) for node, point in dataset["points"].items()
        }
        for start, end, distance, flood, prior, unknown in dataset["edges"]:
            self.graph.add_edge(
                start, end, distance=distance, flood=flood, prior=prior, unknown=unknown
            )
        self.nodes = tuple(self.graph)
        self.lng, self.lat = np.array([self.points[node] for node in self.nodes]).T

    @classmethod
    def read(cls, path: Path):
        return cls(json.loads(path.read_text()))

    def snap(self, point):
        lon, lat = point
        if not STUDY[0] <= lon <= STUDY[2] or not STUDY[1] <= lat <= STUDY[3]:
            raise ValueError("Choose both points inside the Kuttanad study area.")
        _, _, metres = GEOD.inv(
            np.full_like(self.lng, lon), np.full_like(self.lat, lat), self.lng, self.lat
        )
        index = int(np.argmin(metres))
        if metres[index] > MAX_SNAP_METRES:
            raise ValueError("Choose a point within 250 m of a mapped road junction.")
        return self.nodes[index], round(float(metres[index]))

    def summarize(self, nodes):
        segments = [self.graph[a][b] for a, b in itertools.pairwise(nodes)]
        return {
            "coordinates": [self.points[node] for node in nodes],
            **{
                name + "_m": round(sum(segment[name] for segment in segments))
                for name in ("distance", "flood", "prior", "unknown")
            },
        }

    def route(self, origin, destination):
        start, from_offset = self.snap(origin)
        end, to_offset = self.snap(destination)
        if start == end:
            raise ValueError("Choose two different points on the road network.")
        try:
            shortest = nx.dijkstra_path(self.graph, start, end, weight="distance")
        except nx.NetworkXNoPath:
            raise ValueError(
                "No directed road path connects these points in the study area."
            ) from None

        def screened(_a, _b, edge):
            if any(edge[name] > 0 for name in ("flood", "prior", "unknown")):
                return None
            return edge["distance"]

        try:
            alternative = nx.dijkstra_path(self.graph, start, end, weight=screened)
        except nx.NetworkXNoPath:
            alternative = None
        return {
            "origin": self.points[start],
            "destination": self.points[end],
            "origin_offset_m": from_offset,
            "destination_offset_m": to_offset,
            "shortest": self.summarize(shortest),
            "screened": self.summarize(alternative)
            if alternative is not None
            else None,
        }
