"""Apply one authorized operation to a locked fictional scenario."""

from datetime import datetime, timedelta
from typing import Annotated, Literal

from pydantic import AwareDatetime, Field, StrictBool

from apps.api.domain import Action, Contract, Coordinate, Role, State, Transition
from packages.geo.overlay import exposure
from packages.logistics import stock
from packages.logistics.conflicts import Conflict, Reason
from packages.routing.routes import options

Identifier = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
Quantity = Annotated[int, Field(gt=0, strict=True, le=1000000)]


class Operation(Contract):
    version: int = Field(gt=0, strict=True)
    key: Identifier


class Observation(Operation):
    action: Literal["import", "inject", "report", "verify", "close", "withdraw"]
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


class Reconcile(Operation):
    action: Literal["reconcile"]
    request_id: Identifier
    resolution: Literal["return", "loss"]
    reason: str = Field(min_length=1, max_length=160, pattern=r"\S")
    followup_id: Identifier
    confirm: StrictBool


class Advance(Operation):
    action: Literal["replay"]
    minutes: int = Field(gt=0, le=1440, strict=True)


Command = Annotated[
    Observation
    | RequestAction
    | Plan
    | Decision
    | Position
    | Receipt
    | Reconcile
    | Advance,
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


def screen_command(payload: dict, edge_id: str, operation: Operation) -> Observation:
    """Only the available synthetic layer can supply evidence marked as radar."""
    layer = exposure(payload)
    if not layer or not any(
        s["edge"] == edge_id and s["warning"] for s in layer["signals"]
    ):
        raise Conflict(Reason.EVIDENCE, "No available water signal for this segment.")
    return Observation(
        version=operation.version,
        key=operation.key,
        action="import",
        edge_id=edge_id,
        captured_at=layer["captured_at"],
        reason=layer["source"] + " candidate water",
    )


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
            "source": {"import": "radar", "inject": "exercise"}.get(
                command.action, "field"
            ),
            "action": command.action,
            "observer": actor,
            "captured_at": captured.isoformat(),
            "ingested_at": now.isoformat(),
            "expires_at": expires.isoformat() if command.action != "close" else None,
            "direction": [edge["source"], edge["target"]],
            "vehicle": "truck",
            "reason": command.reason,
            "verifier": actor if command.action == "verify" else None,
            "warning": command.warning or command.action in ("import", "inject"),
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
        raise Conflict(
            Reason.VEHICLE, "Check the truck position, capacity and availability."
        )
    plan = delivery["plans"][-1]
    eligible = routes(payload, truck["location"], demand["destination"])["routes"]
    if delivery["remaining"] != plan["edges"] or not any(
        candidate["edges"] == plan["edges"] and candidate["minutes"] == plan["minutes"]
        for candidate in eligible
    ):
        raise Conflict(
            Reason.ROUTE, "The planned route changed. Review the latest routes."
        )
    holds = payload["reservations"]
    existing = holds.get(demand["id"])
    if existing and existing["kits"] != demand["kits"]:
        raise ValueError("Demand changed")
    if sum(r["kits"] for r in holds.values()) > payload["inventory"]["water_kits"]:
        raise Conflict(Reason.STOCK, "Stock no longer covers reservations.")


def reconcile(
    payload: dict, command: Reconcile, actor: Role, demand: dict, delivery: dict
) -> None:
    """Resolve all goods in custody, keeping unfulfilled demand linked separately."""
    if (
        actor != Role.COORDINATOR
        or not command.confirm
        or payload.get("custody_policy") != "truck-v1"
        or delivery["state"] != State.PARTIAL
        or not delivery["loaded"]
        or delivery.get("followup_id")
        or command.followup_id in payload["deliveries"]
    ):
        raise Conflict(
            Reason.STATE, "Confirm an unresolved partial load and a new follow-up ID."
        )
    rid = command.request_id
    remaining = demand["kits"] - delivery["received"]
    reservation = payload["reservations"].get(rid)
    if (
        remaining <= 0
        or remaining != delivery.get("outstanding")
        or reservation != {"truck_id": delivery["truck_id"], "kits": remaining}
    ):
        raise Conflict(Reason.RESERVATION, "The remaining load is no longer reserved.")

    truck = item(payload["vehicles"], delivery["truck_id"])
    if command.resolution == "return":
        # Receipt at a shelter is not proof of a return to the store. The
        # one-way exercise has no inbound trip, so such a return stays blocked.
        if delivery["location"] != "depot" or truck["location"] != "depot":
            raise Conflict(
                Reason.VEHICLE, "Return requires confirmed arrival at the depot."
            )
        stock.release(payload, rid)
    else:
        stock.write_off(payload, rid, remaining)
    delivery["loaded"] = False
    delivery["followup_id"] = command.followup_id
    delivery["reconciliation"] = {
        "resolution": command.resolution,
        "kits": remaining,
        "reason": command.reason,
        "actor": actor,
        "version": command.version + 1,
    }
    payload["requests"].append(
        {
            "id": command.followup_id,
            "followup_of": rid,
            "destination": demand["destination"],
            "kits": remaining,
            "priority": demand["priority"],
        }
    )
    payload["deliveries"][command.followup_id] = initial_delivery()


def apply(
    payload: dict, cmd: Command, actor: Role, *, historical: bool = False
) -> None:
    # Historical imports were journalled before evidence binding was introduced.
    # Replay uses exactly those observations, without fetching today's layer.
    if not historical and isinstance(cmd, Observation) and cmd.action == "import":
        if cmd != screen_command(payload, cmd.edge_id, cmd):
            raise Conflict(
                Reason.EVIDENCE, "Use the available radar observation for this segment."
            )
        if any(
            event["action"] == "import"
            and event["edge_id"] == cmd.edge_id
            and datetime.fromisoformat(event["captured_at"]) == cmd.captured_at
            for event in payload["evidence"]
        ):
            raise Conflict(Reason.EVIDENCE, "This observation was already imported.")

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
            raise Conflict(Reason.VEHICLE, "A reserved load cannot change trucks.")
        truck = item(payload["vehicles"], cmd.truck_id)
        if not reservation and truck["location"] != "depot":
            raise Conflict(
                Reason.VEHICLE, "Return to depot before loading a new order."
            )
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
    custody = payload.get("custody_policy") == "truck-v1"
    if isinstance(cmd, Reconcile):
        reconcile(payload, cmd, actor, demand, delivery)
        return
    if cmd.action == Action.CANCEL:
        if delivery.get("loaded") or (custody and delivery["state"] == State.PARTIAL):
            raise Conflict(
                Reason.STATE, "Reconcile the remaining load before closing this trip."
            )
        transition(delivery, State.CANCELLED)
        if reservation:
            stock.release(payload, rid)
        return
    if (
        cmd.action in (Action.APPROVE, Action.DEPART)
        and delivery["state"] == State.HELD
    ):
        raise Conflict(
            Reason.ROUTE, "This delivery is on hold. Review the latest route."
        )
    if cmd.action == Action.APPROVE:
        transition(delivery, State.APPROVED)
        check_dispatch(payload, demand, delivery)
        stock.reserve(payload, rid, delivery["truck_id"])
        return
    if not reservation or reservation["truck_id"] != delivery["truck_id"]:
        raise Conflict(Reason.RESERVATION, "No active reservation for this truck.")
    truck = item(payload["vehicles"], delivery["truck_id"])
    if (
        truck["location"] != delivery["location"]
        or reservation["kits"] > truck["capacity"]
        or reservation["kits"] > payload["inventory"]["water_kits"]
    ):
        raise Conflict(Reason.VEHICLE, "Refresh this assignment before continuing.")
    if cmd.action == Action.DEPART:
        transition(delivery, State.DISPATCHED)
        check_dispatch(payload, demand, delivery)
        delivery["loaded"] = True
        return
    continuation = (
        custody
        and isinstance(cmd, Receipt)
        and delivery["state"] == State.PARTIAL
        and delivery["loaded"]
        and delivery.get("outstanding") == reservation["kits"]
        and delivery["received"] + reservation["kits"] == demand["kits"]
    )
    if delivery["state"] != State.DISPATCHED and not continuation:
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
        delivery["received"] += cmd.kits
        delivery["outstanding"] = demand["kits"] - delivery["received"]
        delivery["loaded"] = custody and delivery["outstanding"] > 0
        if not delivery["outstanding"]:
            transition(delivery, State.RECEIVED)
        elif not continuation:
            transition(delivery, State.PARTIAL)
