"""Apply one authorized operation to a locked fictional scenario."""

from datetime import datetime, timedelta
from typing import Annotated, Literal

from pydantic import AwareDatetime, Field

from apps.api.domain import Action, Contract, Coordinate, Role, State, Transition
from packages.logistics import stock
from packages.routing.routes import options

Identifier = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
Quantity = Annotated[int, Field(gt=0, strict=True, le=1000000)]


class Operation(Contract):
    version: int = Field(gt=0, strict=True)
    key: Identifier


class Observation(Operation):
    action: Literal["import", "report", "verify", "close", "withdraw"]
    edge_id: Identifier
    reason: str = Field(min_length=1, max_length=160, pattern=r"\S")
    captured_at: AwareDatetime | None = None
    warning: bool = False
    coordinate: Coordinate | None = None


class RequestAction(Operation):
    action: Literal["request"]
    request_id: Identifier
    destination: Identifier
    kits: Quantity
    priority: Quantity


class Plan(Operation):
    action: Literal["plan"]
    request_id: Identifier
    truck_id: Identifier


class Decision(Operation):
    action: Literal["approve", "depart", "cancel"]
    request_id: Identifier


class Position(Operation):
    action: Literal["position"]
    request_id: Identifier
    location: Identifier


class Receipt(Operation):
    action: Literal["receipt"]
    request_id: Identifier
    kits: Quantity


class Advance(Operation):
    action: Literal["replay"]
    minutes: int = Field(gt=0, le=1440, strict=True)


Command = Annotated[
    Observation | RequestAction | Plan | Decision | Position | Receipt | Advance,
    Field(discriminator="action"),
]


def item(items: list[dict], ident: str) -> dict:
    for obj in items:
        if obj["id"] == ident:
            return obj
    raise ValueError("Unknown district identifier")


def refresh(payload: dict) -> None:
    """Rebuild eligibility from the evidence log, never from client flags."""
    now = datetime.fromisoformat(payload["clock"])
    statuses = {}
    for edge in payload["edges"]:
        history = [
            event for event in payload["evidence"] if event["edge_id"] == edge["id"]
        ]
        binding = False
        status = "review"
        for event in history:
            action = event["action"]
            if action == "close":
                binding = True
            if action == "withdraw":
                binding = False
                status = "review"
            if action == "verify" and not binding:
                status = (
                    "verified"
                    if now < datetime.fromisoformat(event["expires_at"])
                    else "review"
                )
            if event["warning"]:
                status = "review"
        statuses[edge["id"]] = "closed" if binding else status
        edge["verified"] = statuses[edge["id"]] == "verified"
    payload["statuses"] = statuses
    for delivery in payload["deliveries"].values():
        if delivery["state"] in (
            State.PLANNED,
            State.APPROVED,
            State.DISPATCHED,
        ) and any(statuses[edge_id] != "verified" for edge_id in delivery["remaining"]):
            transition(delivery, State.HELD)


def routes(payload: dict, source: str, target: str) -> dict:
    item(payload["locations"], source)
    item(payload["locations"], target)
    blocked = {
        edge for edge, status in payload["statuses"].items() if status != "verified"
    }
    return options(payload["edges"], source, target, blocked)


def observe(payload: dict, command: Observation, actor: Role) -> None:
    edge = item(payload["edges"], command.edge_id)
    now = datetime.fromisoformat(payload["clock"])
    captured = command.captured_at or now
    if captured > now or captured.year == 9999:
        raise ValueError("Observation from the future")
    expires = captured + timedelta(hours=6)
    if command.warning and command.action != "report":
        raise ValueError("Only reports accept a warning flag")
    if command.action in ("verify", "withdraw", "close"):
        closed = payload["statuses"][edge["id"]] == "closed"
        if (command.action == "withdraw") != closed:
            raise ValueError("Conflicting closure state")
        if command.action != "close" and (
            expires <= now
            or any(
                e["edge_id"] == edge["id"]
                and datetime.fromisoformat(e["captured_at"]) >= captured
                for e in payload["evidence"]
            )
        ):
            raise ValueError("Stale observation")
    payload["evidence"].append(
        {
            "edge_id": edge["id"],
            "coordinate": command.coordinate.model_dump()
            if command.coordinate
            else None,
            "source": "radar" if command.action == "import" else "field",
            "action": command.action,
            "observer": actor,
            "captured_at": captured.isoformat(),
            "ingested_at": now.isoformat(),
            "expires_at": expires.isoformat() if command.action != "close" else None,
            "direction": [edge["source"], edge["target"]],
            "vehicle": "truck",
            "reason": command.reason,
            "verifier": actor if command.action == "verify" else None,
            "warning": command.warning or command.action == "import",
        }
    )
    refresh(payload)


def initial_delivery() -> dict:
    return {
        "state": State.REQUESTED,
        "truck_id": None,
        "location": None,
        "plans": [],
        "remaining": [],
        "received": 0,
        "loaded": False,
    }


def initialize(payload: dict) -> None:
    payload["reservations"] = {}
    payload["deliveries"] = {
        req["id"]: initial_delivery() for req in payload["requests"]
    }
    payload["evidence"] = []
    refresh(payload)
    for edge in payload["edges"]:
        observe(
            payload,
            Observation(
                action="verify",
                version=1,
                key=edge["id"],
                edge_id=edge["id"],
                reason="Simulated inspection",
            ),
            Role.INSPECTOR,
        )


def transition(delivery: dict, state: State) -> None:
    Transition.model_validate({"before": delivery["state"], "after": state})
    delivery["state"] = state


def check_dispatch(payload: dict, demand: dict, delivery: dict) -> None:
    """Validate the proposed trip against the locked snapshot, including on resume."""
    truck = item(payload["vehicles"], delivery["truck_id"])
    if (
        not truck.get("available", True)
        or truck["location"] != delivery["location"]
        or truck["capacity"] < demand["kits"]
    ):
        raise ValueError("Vehicle changed")
    plan = delivery["plans"][-1]
    eligible = routes(payload, truck["location"], demand["destination"])["routes"]
    if delivery["remaining"] != plan["edges"] or not any(
        candidate["edges"] == plan["edges"] and candidate["minutes"] == plan["minutes"]
        for candidate in eligible
    ):
        raise ValueError("Planned route no longer eligible")
    holds = payload["reservations"]
    existing = holds.get(demand["id"])
    if existing and existing["kits"] != demand["kits"]:
        raise ValueError("Demand changed")
    if sum(r["kits"] for r in holds.values()) > payload["inventory"]["water_kits"]:
        raise ValueError("Insufficient stock for reservations")


def apply(payload: dict, cmd: Command, actor: Role) -> None:
    # A synthetic clock gives a strict order to operations even in a fast replay.
    now = datetime.fromisoformat(payload["clock"])
    step = (
        timedelta(minutes=cmd.minutes)
        if isinstance(cmd, Advance)
        else timedelta(seconds=1)
    )
    payload["clock"] = (now + step).isoformat()
    refresh(payload)
    if isinstance(cmd, Advance):
        return
    if isinstance(cmd, Observation):
        observe(payload, cmd, actor)
        return
    rid = cmd.request_id
    if isinstance(cmd, RequestAction):
        if rid in payload["deliveries"]:
            raise ValueError("Duplicate request")
        if item(payload["locations"], cmd.destination)["kind"] not in {
            "shelter",
            "hospital",
            "village",
        }:
            raise ValueError("Invalid destination")
        payload["requests"].append(
            {
                "id": rid,
                "destination": cmd.destination,
                "kits": cmd.kits,
                "priority": cmd.priority,
            }
        )
        payload["deliveries"][rid] = initial_delivery()
        return
    demand = item(payload["requests"], rid)
    delivery = payload["deliveries"][rid]
    reservation = payload["reservations"].get(rid)
    if isinstance(cmd, Plan):
        if delivery["state"] not in (State.REQUESTED, State.HELD, State.PLANNED):
            raise ValueError("Cannot revise this trip")
        if reservation and reservation["truck_id"] != cmd.truck_id:
            raise ValueError("Cannot transfer a loaded truck")
        truck = item(payload["vehicles"], cmd.truck_id)
        if not reservation and truck["location"] != "depot":
            raise ValueError("Return to depot before loading a new order")
        choices = routes(payload, truck["location"], demand["destination"])["routes"]
        delivery["location"] = truck["location"]
        delivery["truck_id"] = cmd.truck_id
        if not choices or not choices[0]["edges"]:
            if delivery["state"] != State.HELD:
                transition(delivery, State.HELD)
            delivery["remaining"] = []
            return
        if delivery["state"] != State.PLANNED:
            transition(delivery, State.PLANNED)
        plan = {
            **choices[0],
            "version": cmd.version + 1,
            "truck_id": cmd.truck_id,
            "location": truck["location"],
        }
        delivery["plans"].append(plan)
        delivery["remaining"] = plan["edges"].copy()
        return
    if cmd.action == Action.CANCEL:
        if delivery.get("loaded"):
            raise ValueError("Loaded stock must be reconciled before cancellation")
        transition(delivery, State.CANCELLED)
        if reservation:
            stock.release(payload, rid)
        return
    if cmd.action == Action.APPROVE:
        transition(delivery, State.APPROVED)
        check_dispatch(payload, demand, delivery)
        stock.reserve(payload, rid, delivery["truck_id"])
        return
    if not reservation or reservation["truck_id"] != delivery["truck_id"]:
        raise ValueError("Missing or changed reservation")
    truck = item(payload["vehicles"], delivery["truck_id"])
    if (
        truck["location"] != delivery["location"]
        or reservation["kits"] > truck["capacity"]
        or reservation["kits"] > payload["inventory"]["water_kits"]
    ):
        raise ValueError("Truck or inventory changed")
    if cmd.action == Action.DEPART:
        transition(delivery, State.DISPATCHED)
        check_dispatch(payload, demand, delivery)
        delivery["loaded"] = True
        return
    if delivery["state"] != State.DISPATCHED:
        raise ValueError("Delivery is not in transit")
    if isinstance(cmd, Position):
        for index, edge_id in enumerate(delivery["remaining"]):
            edge = item(payload["edges"], edge_id)
            if edge["target"] == cmd.location:
                truck["location"] = delivery["location"] = cmd.location
                del delivery["remaining"][: index + 1]
                return
        raise ValueError("Position is off route")
    if isinstance(cmd, Receipt):
        if delivery["remaining"] or delivery["location"] != demand["destination"]:
            raise ValueError("Truck has not arrived")
        stock.receive(payload, rid, cmd.kits)
        delivery["loaded"] = False
        delivery["received"] = cmd.kits
        delivery["outstanding"] = demand["kits"] - cmd.kits
        transition(
            delivery, State.RECEIVED if cmd.kits == demand["kits"] else State.PARTIAL
        )
