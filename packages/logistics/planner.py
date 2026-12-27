"""Single-wave, whole-request allocations. A suggestion never reserves stock."""

from datetime import datetime, timedelta
from time import perf_counter

from ortools.sat.python import cp_model

from packages.routing.routes import options


def candidates(payload: dict) -> tuple[list, dict, int]:
    holds = payload.get("reservations", {})
    busy = {r["truck_id"] for r in holds.values()}
    free = payload["inventory"]["water_kits"] - sum(r["kits"] for r in holds.values())
    if free < 0:
        raise ValueError("Overbooked stock")
    trucks = [
        truck
        for truck in payload["vehicles"]
        if truck["id"] not in busy
        and truck.get("available", True)
        and truck["location"] == "depot"
    ]
    blocked = {k for k, v in payload.get("statuses", {}).items() if v != "verified"}
    now = datetime.fromisoformat(payload["clock"])
    offers = []
    pending = {}
    for request in payload["requests"]:
        rid = request["id"]
        delivery = payload.get("deliveries", {}).get(rid, {})
        # A partial load is still demand until receipt. After reconciliation
        # only its linked follow-up represents the balance.
        if (
            delivery.get("followup_id")
            or (rid in holds and delivery.get("state") != "partial")
            or delivery.get("state")
            in (
                "received",
                "cancelled",
                "dispatched",
                "approved",
            )
        ):
            continue
        kits = request["kits"] - delivery.get("received", 0)
        if type(kits) is not int or kits <= 0:
            raise ValueError("Invalid demand")
        pending[rid] = {
            "kits": kits,
            "priority": request["priority"],
            "reason": "competition",
        }
        if delivery.get("state") == "partial":
            pending[rid]["reason"] = "partial receipt requires follow-up"
            continue
        if kits > free:
            pending[rid]["reason"] = "stock"
            continue
        eligible = [truck for truck in trucks if truck["capacity"] >= kits]
        if not eligible:
            pending[rid]["reason"] = "capacity or availability"
            continue
        routes = options(payload["edges"], "depot", request["destination"], blocked)[
            "routes"
        ]
        if not routes:
            pending[rid]["reason"] = "no verified route"
            continue
        path = routes[0]
        arrival = now + timedelta(minutes=path["minutes"])
        if (
            "earliest" in request
            and arrival < datetime.fromisoformat(request["earliest"])
        ) or (
            "latest" in request and arrival > datetime.fromisoformat(request["latest"])
        ):
            pending[rid]["reason"] = "window"
            continue
        for truck in eligible:
            offers.append(
                {
                    "request_id": rid,
                    "truck_id": truck["id"],
                    "kits": kits,
                    "priority": request["priority"],
                    **path,
                }
            )
    return (
        sorted(
            offers,
            key=lambda x: (x["minutes"], x["priority"], x["request_id"], x["truck_id"]),
        ),
        pending,
        free,
    )


def greedy(offers: list, free: int) -> list:
    chosen = []
    used = set()
    assigned = set()
    for offer in offers:
        if (
            offer["kits"] <= free
            and offer["truck_id"] not in used
            and offer["request_id"] not in assigned
        ):
            chosen.append(offer)
            used.add(offer["truck_id"])
            assigned.add(offer["request_id"])
            free -= offer["kits"]
    return chosen


def optimize(offers: list, free: int, deadline: float) -> tuple[list, str]:
    model = cp_model.CpModel()
    accepted = [model.new_bool_var(str(i)) for i in range(len(offers))]
    pairs = list(zip(offers, accepted, strict=True))
    for field in ("request_id", "truck_id"):
        for key in sorted({o[field] for o in offers}):
            model.add_at_most_one(v for o, v in pairs if o[field] == key)
    model.add(sum(o["kits"] * v for o, v in pairs) <= free)
    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = 1
    # Freeze each urgency tier before optimizing the next, avoiding large weights.
    priorities = sorted({o["priority"] for o in offers})
    for tier in [*priorities, None]:
        if tier is None:
            model.minimize(sum(o["minutes"] * v for o, v in pairs))
        else:
            demand = sum(o["kits"] * v for o, v in pairs if o["priority"] == tier)
            model.maximize(demand)
        solver.parameters.max_time_in_seconds = max(0.0, deadline - perf_counter())
        status = solver.solve(model)
        if status in (cp_model.FEASIBLE, cp_model.UNKNOWN):
            return greedy(offers, free), "timeout: nearest-feasible fallback"
        if status != cp_model.OPTIMAL:
            raise ValueError("Invalid allocation model")
        if tier is not None:
            model.add(demand == solver.value(demand))
    return [o for o, v in pairs if solver.boolean_value(v)], "optimal"


def plan(payload: dict, *, baseline: bool = False, timeout: float = 1.0) -> dict:
    start = perf_counter()
    offers, pending, free = candidates(payload)
    if baseline:
        chosen, status = greedy(offers, free), "nearest-feasible"
    elif not offers:
        chosen, status = [], "no feasible assignments"
    else:
        chosen, status = optimize(offers, free, start + timeout)
    for assignment in chosen:
        del pending[assignment["request_id"]]
    return {
        "assignments": chosen,
        "unallocated": pending,
        "status": status,
        "unmet_urgent_kits": sum(
            r["kits"] for r in pending.values() if r["priority"] == 1
        ),
        "travel_minutes": sum(o["minutes"] for o in chosen),
        "runtime_ms": (perf_counter() - start) * 1000,
    }
