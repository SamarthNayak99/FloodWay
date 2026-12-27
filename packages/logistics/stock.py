"""Apply inside the transaction holding the scenario row lock."""

from packages.logistics.conflicts import Conflict, Reason


def reserve(payload, request_id, truck_id):
    holds = payload.get("reservations", {})
    if request_id in holds:
        if holds[request_id]["truck_id"] == truck_id:
            return
        raise Conflict(Reason.VEHICLE, "Already reserved on another vehicle.")
    truck = next((t for t in payload["vehicles"] if t["id"] == truck_id), None)
    request = next((r for r in payload["requests"] if r["id"] == request_id), None)
    if not truck or not request or not truck.get("available", True):
        raise Conflict(Reason.VEHICLE, "Unknown request or unavailable vehicle.")
    if any(h["truck_id"] == truck_id for h in holds.values()):
        raise Conflict(Reason.VEHICLE, "Vehicle busy.")
    kits = request["kits"]
    free = payload["inventory"]["water_kits"] - sum(h["kits"] for h in holds.values())
    if type(kits) is not int or kits <= 0:
        raise ValueError("Invalid quantity")
    if kits > truck["capacity"]:
        raise Conflict(Reason.VEHICLE, "The chosen truck cannot carry this load.")
    if kits > free:
        raise Conflict(Reason.STOCK, "Insufficient unreserved kits for this delivery.")
    payload.setdefault("reservations", {})[request_id] = {
        "truck_id": truck_id,
        "kits": kits,
    }


def release(payload, request_id):
    payload.get("reservations", {}).pop(request_id, None)


def receive(payload, request_id, kits):
    held = payload.get("reservations", {}).get(request_id)
    if not held or type(kits) is not int or not 0 < kits <= held["kits"]:
        raise ValueError("Receipt outside reservation")
    if kits > payload["inventory"]["water_kits"]:
        raise Conflict(Reason.STOCK, "The remaining stock cannot cover this receipt.")
    payload["inventory"]["water_kits"] -= kits
    if payload.get("custody_policy") == "truck-v1" and held["kits"] > kits:
        held["kits"] -= kits
    else:
        release(payload, request_id)


def write_off(payload, request_id, kits):
    """Account for lost stock without recording it as received."""
    held = payload.get("reservations", {}).get(request_id)
    if not held or held["kits"] != kits or kits > payload["inventory"]["water_kits"]:
        raise Conflict(Reason.STOCK, "The load no longer matches the reserved stock.")
    payload["inventory"]["water_kits"] -= kits
    release(payload, request_id)
