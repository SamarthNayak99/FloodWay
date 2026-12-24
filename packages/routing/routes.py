"""Directed routing with stable segment identities, including parallel roads."""

from itertools import islice
from math import isfinite

import networkx as nx


def graph(edges, vehicle="truck"):
    roads = nx.MultiDiGraph()
    seen = set()
    for edge in edges:
        key = edge["id"]
        if key in seen or any(
            not isfinite(edge[k]) or edge[k] <= 0 for k in ("length_m", "minutes")
        ):
            raise ValueError("Invalid segment key or weight")
        seen.add(key)
        if vehicle in edge.get("excluded_vehicles", ()) or f"no-{vehicle}" in edge.get(
            "restrictions", ()
        ):
            continue
        roads.add_edge(edge["source"], edge["target"], key=key, **edge)
    return roads


def options(edges, source, target, blocked, vehicle="truck"):
    roads = graph(edges, vehicle)
    # Split each road at a unique node for loopless alternatives on parallel edges.
    eligible = nx.DiGraph()
    candidates = set()
    weights = {}
    if source not in roads or target not in roads:
        return {"routes": [], "unresolved": []}
    upstream = nx.ancestors(roads, target) | {target}
    downstream = nx.descendants(roads, source) | {source}
    for u, v, key, data in roads.edges(keys=True, data=True):
        if u not in downstream or v not in upstream:
            continue
        if key in blocked or not data.get("verified") or data.get("boundary"):
            candidates.add(key)
            continue
        weights[key] = data["minutes"]
        eligible.add_edge(u, (key,), weight=weights[key])
        eligible.add_edge((key,), v, weight=0)
    routes = []
    if (
        source != target
        and source in eligible
        and target in eligible
        and nx.has_path(eligible, source, target)
    ):
        for path in islice(
            nx.shortest_simple_paths(eligible, source, target, weight="weight"), 2
        ):
            ids = [node[0] for node in path[1::2]]
            routes.append({"edges": ids, "minutes": sum(weights[k] for k in ids)})
    return {"routes": routes, "unresolved": sorted(candidates)}
