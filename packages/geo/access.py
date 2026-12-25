"""Directed access estimates for fictional communities."""

import networkx as nx

from packages.routing.routes import graph


def access(payload, population, reopen=None):
    roads = graph(payload["edges"])
    roads.remove_edges_from(
        [
            (u, v, k)
            for u, v, k, e in roads.edges(keys=True, data=True)
            if e.get("boundary")
            or (k != reopen and payload["statuses"].get(k) != "verified")
        ]
    )
    result = {}
    for kind in ("depot", "hospital"):
        sites = [p["id"] for p in payload["locations"] if p["kind"] == kind]
        for direction, network in (("from", roads), ("to", roads.reverse(copy=False))):
            reached = set(sites)
            for site in sites:
                if site in network:
                    reached.update(nx.descendants(network, site))
            result[f"{direction}_{kind}"] = {
                "served": sorted(reached.intersection(population)),
                "people": sum(n for k, n in population.items() if k in reached),
            }
    return result


def inspections(payload, population):
    base = access(payload, population)
    queue = []
    for edge in payload["edges"]:
        k = edge["id"]
        status = payload["statuses"].get(k, "unknown")
        if status == "verified" and not edge["boundary"]:
            continue
        trial = access(payload, population, k)
        gain = {
            metric: trial[metric]["people"] - value["people"]
            for metric, value in base.items()
        }
        additional = set()
        for metric, value in base.items():
            additional.update(set(trial[metric]["served"]) - set(value["served"]))
        queue.append(
            {
                "edge": k,
                "reason": "boundary" if edge["boundary"] else status,
                "gains": gain,
                "people": sum(population[x] for x in additional),
            }
        )
    return sorted(queue, key=lambda item: (-item["people"], item["edge"]))
