"""Apply inside the transaction holding the scenario row lock."""


def reserve(payload, request_id, truck_id):
    holds = payload.get("reservations", {})
    if request_id in holds:
        if holds[request_id]["truck_id"] == truck_id:
            return
        raise ValueError("Already reserved on another vehicle")
    truck = next((t for t in payload["vehicles"] if t["id"] == truck_id), None)
    request = next((r for r in payload["requests"] if r["id"] == request_id), None)
    if not truck or not request or not truck.get("available", True):
        raise ValueError("Unknown request or unavailable vehicle")
    if any(h["truck_id"] == truck_id for h in holds.values()):
        raise ValueError("Vehicle busy")
    kits = request["kits"]
    free = payload["inventory"]["water_kits"] - sum(h["kits"] for h in holds.values())
    if type(kits) is not int or not 0 < kits <= min(free, truck["capacity"]):
        raise ValueError("Invalid quantity, insufficient stock or vehicle capacity")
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
    payload["inventory"]["water_kits"] -= kits
    release(payload, request_id)
