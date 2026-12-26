"""Distance and retrospective radar exposure along a directed OSM network."""

import itertools
import json
from math import cos, radians
from pathlib import Path

import networkx as nx
import numpy as np
import rasterio
from pyproj import Geod
from shapely import STRtree, box
from shapely import points as make_points

from packages.earth.manifest import STUDY
from packages.geo.radar_exposure import exposure

GEOD = Geod(ellps="WGS84")
MAX_SNAP_METRES = 250


def write_network(graph, points, raster: Path | None, destination: Path):
    """Store OSM topology and approximate evidence length for each directed edge."""
    if raster is not None:
        with rasterio.open(raster) as src:
            if src.crs is None or src.crs.to_epsg() != 4326:
                raise ValueError("Expected WGS84 radar grid")
            raw = src.read(1)
            pixels = np.where(
                (src.read_masks(1) > 0) & np.isin(raw, [0, 1, 2]), raw, 255
            ).astype(np.uint8)
            transform = src.transform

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
            if raster is None:
                edges.append([start, end, length, 0, 0, length])
                continue
            classified[key] = [
                length,
                *exposure(pixels, transform, (lon1, lat1), (lon2, lat2), length),
            ]
        edges.append([start, end, *classified[key]])
    destination.write_text(
        json.dumps(
            {"points": {n: points[n] for n in graph}, "edges": edges},
            separators=(",", ":"),
        )
    )


class AtlasRouter:
    def __init__(self, dataset: dict, bounds=STUDY):
        west, south, east, north = bounds
        if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
            raise ValueError("Invalid study bounds")
        self.bounds = tuple(bounds)
        self.graph = nx.DiGraph()
        self.points = {
            int(node): tuple(point) for node, point in dataset["points"].items()
        }
        for start, end, distance, flood, prior, unknown in dataset["edges"]:
            self.graph.add_edge(
                start, end, distance=distance, flood=flood, prior=prior, unknown=unknown
            )
        self.screened_graph = nx.DiGraph()
        self.screened_graph.add_weighted_edges_from(
            (start, end, edge["distance"])
            for start, end, edge in self.graph.edges(data=True)
            if not (edge["flood"] or edge["prior"] or edge["unknown"])
        )
        self.nodes = tuple(self.graph)
        if not self.nodes:
            raise ValueError("Empty road network")
        self.lng, self.lat = np.asarray(
            [self.points[node] for node in self.nodes], dtype=float
        ).T
        if not np.all(
            (self.lng >= west)
            & (self.lng <= east)
            & (self.lat >= south)
            & (self.lat <= north)
        ):
            raise ValueError("Road network outside configured study bounds")
        self.index = STRtree(make_points(self.lng, self.lat))

    @classmethod
    def read(cls, path: Path, bounds=STUDY):
        return cls(json.loads(path.read_text()), bounds=bounds)

    def snap(self, point):
        lon, lat = point
        west, south, east, north = self.bounds
        if not west <= lon <= east or not south <= lat <= north:
            raise ValueError("Choose both points inside the selected study area.")
        # 110 km per degree is below WGS84 meridional and equatorial scale.
        # Widen the longitude search at the farthest possible latitude.
        dy = MAX_SNAP_METRES / 110000
        dx = dy / max(1e-9, cos(radians(min(90, abs(lat) + dy))))
        candidates = np.sort(
            self.index.query(box(lon - dx, lat - dy, lon + dx, lat + dy))
        )
        if candidates.size:
            x = self.lng[candidates]
            y = self.lat[candidates]
            _, _, metres = GEOD.inv(np.full_like(x, lon), np.full_like(y, lat), x, y)
            best = int(np.argmin(metres))
            if metres[best] <= MAX_SNAP_METRES:
                return self.nodes[candidates[best]], round(float(metres[best]))
        raise ValueError("Choose a point within 250 m of a mapped road node.")

    def summarize(self, nodes):
        segments = [self.graph[a][b] for a, b in itertools.pairwise(nodes)]
        return {
            "coordinates": [self.points[node] for node in nodes],
            **{
                name + "_m": sum(segment[name] for segment in segments)
                for name in ("distance", "flood", "prior", "unknown")
            },
        }

    def route(self, origin, destination):
        start, from_offset = self.snap(origin)
        end, to_offset = self.snap(destination)
        if start == end:
            raise ValueError("Choose two different points on the road network.")
        try:
            _, shortest = nx.bidirectional_dijkstra(
                self.graph, start, end, weight="distance"
            )
        except nx.NetworkXNoPath:
            raise ValueError(
                "No directed road path connects these points in the study area."
            ) from None

        alternative = None
        if start in self.screened_graph and end in self.screened_graph:
            try:
                _, alternative = nx.bidirectional_dijkstra(
                    self.screened_graph, start, end
                )
            except nx.NetworkXNoPath:
                pass
        return {
            "verified": False,
            "origin": self.points[start],
            "destination": self.points[end],
            "origin_offset_m": from_offset,
            "destination_offset_m": to_offset,
            "shortest": self.summarize(shortest),
            "screened": self.summarize(alternative)
            if alternative is not None
            else None,
        }
