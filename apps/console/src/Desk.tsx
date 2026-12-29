import { useEffect, useState, type FormEvent } from "react";
import { api, getDistrict, type District, type Route } from "./district";

import "./operations.css";

function bestFit(district: District, kits: number) {
  const busy = new Set(
    Object.values(district.reservations).map((item) => item.truck_id),
  );
  return district.vehicles
    .filter(
      (vehicle) =>
        vehicle.location === "depot" &&
        !busy.has(vehicle.id) &&
        (!("available" in vehicle) || vehicle.available !== false) &&
        vehicle.capacity >= kits,
    )
    .sort((a, b) => a.capacity - b.capacity || a.id.localeCompare(b.id))[0];
}

type Audit = {
  reason: string;
  version: number;
  actor: string;
  after_state: { request?: string; state?: string; holds?: string[] };
};
type Options = { routes: Route[]; unresolved: string[]; version: number };

export default function Desk({
  token,
  district: d,
  update,
}: {
  token: string;
  district: District;
  update: (d: District) => void;
}) {
  const [rid, choose] = useState(d.requests[0]?.id ?? "");
  const [search, setSearch] = useState("");
  const [state, setState] = useState("");
  const [truck, pick] = useState("");
  const [role, setRole] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{
    query: string;
    options: Options;
    audit: Audit[];
  }>();
  const [retry, reload] = useState(0);
  const delivery = d.deliveries[rid];
  const request = d.requests.find((r) => r.id === rid);
  const suggested =
    request && delivery?.state === "requested"
      ? bestFit(d, request.kits)
      : undefined;
  const selectedTruck =
    d.reservations[rid]?.truck_id ??
    (truck || delivery?.truck_id || suggested?.id);
  const vehicle =
    d.vehicles.find((t) => t.id === selectedTruck) ?? d.vehicles[0];
  const source = vehicle?.location;
  const target = request?.destination;
  const query = new URLSearchParams({
    source: source ?? "",
    target: target ?? "",
  }).toString();
  const display =
    result?.query === query && result.options.version === d.version
      ? result
      : undefined;
  const coordinator = role === "coordinator";
  const location = (id: string) =>
    d.locations.find((p) => p.id === id)?.name ?? id;

  const matches = d.requests
    .filter(
      (item) =>
        (!state || d.deliveries[item.id].state === state) &&
        (item.id + " " + location(item.destination))
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
    )
    .sort((a, b) => a.priority - b.priority);
  const pending = d.requests.filter(
    (item) => !["received", "cancelled"].includes(d.deliveries[item.id].state),
  );
  const due = pending.reduce(
    (sum, item) =>
      sum + Math.max(0, item.kits - d.deliveries[item.id].received),
    0,
  );
  const urgent = pending.filter((item) => item.priority === 1);
  const holds = pending.filter(
    (item) => d.deliveries[item.id].state === "held",
  );
  const partial = pending.filter(
    (item) => d.deliveries[item.id].state === "partial",
  );
  function triage(filter: string, requests: District["requests"]) {
    const next = requests.slice().sort((a, b) => a.priority - b.priority)[0];
    setSearch("");
    setState(filter);
    if (next) {
      choose(next.id);
      pick("");
    }
  }
  const reserved = Object.values(d.reservations).reduce(
    (total, item) => total + item.kits,
    0,
  );
  const stock = d.inventory.water_kits;
  const free = stock === undefined ? undefined : stock - reserved;
  const vehicleBusy = Object.entries(d.reservations).some(
    ([id, item]) => id !== rid && item.truck_id === vehicle?.id,
  );
  const deliveryLoaded =
    delivery && "loaded" in delivery && delivery.loaded === true;
  const edges = new Map(d.edges.map((edge) => [edge.id, edge]));

  useEffect(() => {
    let live = true;
    async function load() {
      const { role } = await api<{ role: string }>(token, "me");
      if (!live) return;
      setRole(role);
      if (!source || !target) return;
      const [options, audit] = await Promise.all([
        api<Options>(token, "routes?" + query),
        role === "coordinator" ? api<Audit[]>(token, "audit") : [],
      ]);
      if (!live) return;
      if (options.version !== d.version) throw new Error("changed");
      setResult({ query, options, audit });
    }
    load().catch(() => {
      if (live)
        setError(
          "Unable to verify this snapshot. Refresh the district before dispatch.",
        );
    });
    return () => {
      live = false;
    };
  }, [token, source, target, query, d.version, retry]);

  async function run(command?: {
    action: string;
    request_id: string;
    [key: string]: unknown;
  }) {
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      const fresh = await getDistrict(
        token,
        command
          ? { ...command, key: crypto.randomUUID(), version: d.version }
          : undefined,
      );
      update(fresh);
      if (command?.action === "request") {
        setSearch("");
        setState("");
        choose(command.request_id);
        pick("");
      }
      reload((count) => count + 1);
    } catch (err) {
      setError(
        err instanceof Error && err.message === "409"
          ? "Action rejected. Check stock, vehicle availability and route changes. Refresh before trying again."
          : "Unable to confirm this operation. Refresh to check its outcome.",
      );
    } finally {
      setBusy(false);
    }
  }
  function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void run({
      action: "request",
      request_id: crypto.randomUUID(),
      destination: data.get("destination"),
      kits: Number(data.get("kits")),
      priority: Number(data.get("priority")),
    });
  }
  const latest = delivery?.plans.at(-1);
  return (
    <div className="desk">
      <div className="title">
        <div>
          <small>
            {role || "Checking access"} · Revision {d.version}
          </small>
          <h1>Request desk</h1>
        </div>
        <button disabled={busy} onClick={() => run()}>
          Refresh district
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {coordinator && (
        <div
          className="ops-workload"
          aria-label="Delivery backlog"
          role="group"
        >
          <div>
            <span>Outstanding demand</span>
            <strong>{due} kits</strong>
          </div>
          <div>
            <span>Open requests</span>
            <strong>
              {pending.length} · {urgent.length} urgent
            </strong>
          </div>
          <button
            disabled={busy || !holds.length}
            onClick={() => triage("held", holds)}
          >
            <span>Review holds</span>
            <strong>{holds.length}</strong>
          </button>
          <button
            disabled={busy || !partial.length}
            onClick={() => triage("partial", partial)}
          >
            <span>Review partial deliveries</span>
            <strong>{partial.length}</strong>
          </button>
        </div>
      )}
      {coordinator && (
        <details>
          <summary>New request</summary>
          <form onSubmit={create}>
            <label>
              Destination
              <select required name="destination">
                {d.locations
                  .filter((p) =>
                    ["shelter", "hospital", "village"].includes(p.kind),
                  )
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Water kits
              <input
                name="kits"
                type="number"
                required
                defaultValue="80"
                min="1"
                max="1000000"
              />
            </label>
            <label>
              Priority (1 is highest)
              <input
                name="priority"
                type="number"
                required
                min="1"
                max="1000000"
                defaultValue="1"
              />
            </label>
            <button disabled={busy || !!error}>Create request</button>
          </form>
        </details>
      )}
      <div className="workspace">
        <section>
          <h2>Delivery requests</h2>
          {d.requests.length === 0 && <p>No requests.</p>}
          <div className="queue-filters">
            <label>
              Find a request
              <input
                type="search"
                placeholder="Location or request ID"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <label>
              Delivery state
              <select value={state} onChange={(e) => setState(e.target.value)}>
                <option value="">All states</option>
                {[...new Set(d.requests.map((r) => d.deliveries[r.id].state))]
                  .sort()
                  .map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                {state &&
                  !d.requests.some(
                    (r) => d.deliveries[r.id].state === state,
                  ) && <option value={state}>{state}</option>}
              </select>
            </label>
            <p aria-live="polite">
              {matches.length} of {d.requests.length} · Highest priority first
            </p>
            {(search || state) && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setState("");
                }}
              >
                Clear filters
              </button>
            )}
          </div>
          {matches.map((r) => (
            <button
              key={r.id}
              disabled={busy}
              className="request"
              aria-pressed={r.id === rid}
              onClick={() => {
                choose(r.id);
                pick("");
              }}
            >
              <strong>
                {location(r.destination)} · {r.kits} kits
              </strong>
              <br />
              {r.id} · P{r.priority} · {d.deliveries[r.id].state}
            </button>
          ))}
        </section>
        {delivery && request && (
          <section>
            <h2>
              {location(request.destination)} · {request.kits} kits
            </h2>
            <div className="info">
              {!matches.some((item) => item.id === rid) && (
                <p>Selected request {rid} is outside the current filters.</p>
              )}
              <p role="status">
                Delivery {delivery.state} · {d.reservations[rid]?.kits ?? 0}{" "}
                reserved · {delivery.received} received
              </p>
              {delivery.state === "held" && (
                <p role="alert">
                  Hold dispatch. Review road access from the last verified
                  position.
                </p>
              )}
              <label>
                Vehicle
                <select
                  value={vehicle?.id ?? ""}
                  disabled={busy || !!d.reservations[rid]}
                  onChange={(e) => pick(e.target.value)}
                >
                  {d.vehicles.map((v) => (
                    <option value={v.id} key={v.id}>
                      {v.id} · {v.capacity} kits · {location(v.location)}
                    </option>
                  ))}
                </select>
              </label>
              {coordinator &&
                vehicle &&
                !["received", "cancelled", "partial", "dispatched"].includes(
                  delivery.state,
                ) && (
                  <div className="dispatch-check" aria-live="polite">
                    {suggested?.id === vehicle.id && !truck && (
                      <p className="ops-fit">
                        Smallest available truck that fits ·{" "}
                        {vehicle.capacity - request.kits} spare kit spaces
                      </p>
                    )}
                    {!suggested && delivery.state === "requested" && (
                      <strong>
                        No available truck at the depot fits this request.
                      </strong>
                    )}
                    {free !== undefined && (
                      <p>
                        {free} kits available · {reserved} reserved across all
                        requests
                      </p>
                    )}
                    {vehicleBusy && (
                      <strong>Vehicle reserved for another request.</strong>
                    )}
                    {!d.reservations[rid] && vehicle.location !== "depot" && (
                      <strong>
                        Vehicle must return to the depot before loading.
                      </strong>
                    )}
                    {vehicle.capacity < request.kits && (
                      <strong>
                        Vehicle capacity is {request.kits - vehicle.capacity}{" "}
                        kits short.
                      </strong>
                    )}
                    {free !== undefined &&
                      !d.reservations[rid] &&
                      free < request.kits && (
                        <strong>
                          Stock is {request.kits - free} kits short for
                          approval.
                        </strong>
                      )}
                  </div>
                )}
              <h3>Verified routes</h3>
              {display ? (
                <>
                  {display.options.routes.length === 0 && (
                    <p>No verified route from {location(source!)}.</p>
                  )}
                  {display.options.routes.map((route) => (
                    <details key={route.edges.join(",")} className="itinerary">
                      <summary>
                        <b>{route.minutes} min</b> · {route.edges.join(" → ")}
                      </summary>
                      <ol>
                        {route.edges.map((id) => {
                          const edge = edges.get(id);
                          return (
                            <li key={id}>
                              {edge
                                ? location(edge.source) +
                                  " → " +
                                  location(edge.target)
                                : id}
                              {edge &&
                                "length_m" in edge &&
                                typeof edge.length_m === "number" &&
                                "minutes" in edge &&
                                typeof edge.minutes === "number" && (
                                  <>
                                    {" "}
                                    · {(edge.length_m / 1000).toFixed(2)} km ·{" "}
                                    {edge.minutes} min
                                  </>
                                )}
                            </li>
                          );
                        })}
                      </ol>
                    </details>
                  ))}
                  {display.options.unresolved.map((edge) => (
                    <p key={edge}>
                      {edge} ·{" "}
                      {d.edges.find((e) => e.id === edge)?.boundary
                        ? "boundary uncertain"
                        : d.statuses[edge]}
                    </p>
                  ))}
                </>
              ) : (
                !error && <p>Checking routes…</p>
              )}
              {latest && (
                <p>
                  Last plan · {latest.truck_id} · {latest.minutes} min ·{" "}
                  {latest.edges.join(" → ")}
                </p>
              )}
              {coordinator && (
                <>
                  {["requested", "planned", "held"].includes(
                    delivery.state,
                  ) && (
                    <button
                      disabled={busy || !display || !!error}
                      onClick={() =>
                        run({
                          action: "plan",
                          request_id: rid,
                          truck_id: vehicle?.id,
                        })
                      }
                    >
                      Plan delivery
                    </button>
                  )}
                  {delivery.state === "planned" && (
                    <button
                      disabled={
                        busy ||
                        !display ||
                        !!error ||
                        vehicle?.id !== latest?.truck_id ||
                        !display.options.routes.length
                      }
                      onClick={() =>
                        run({ action: "approve", request_id: rid })
                      }
                    >
                      Approve plan
                    </button>
                  )}
                  {!deliveryLoaded &&
                    ["requested", "planned", "held", "approved"].includes(
                      delivery.state,
                    ) && (
                      <button
                        className="cancel-request"
                        disabled={busy || !display || !!error}
                        onClick={() => {
                          if (
                            window.confirm(
                              "Cancel " +
                                rid +
                                " for " +
                                location(request.destination) +
                                "? This releases any reserved kits and cannot be undone.",
                            )
                          ) {
                            void run({ action: "cancel", request_id: rid });
                          }
                        }}
                      >
                        Cancel request
                      </button>
                    )}
                  <h3>Delivery timeline</h3>
                  <ol>
                    {display?.audit
                      .filter(
                        (a) =>
                          a.after_state.request === rid ||
                          a.reason === "seed" ||
                          a.after_state.holds?.includes(rid),
                      )
                      .map((a) => (
                        <li key={a.version}>
                          #{a.version} · {a.actor} · {a.reason} ·{" "}
                          {a.after_state.request === rid
                            ? a.after_state.state
                            : a.reason === "seed"
                              ? "seeded"
                              : "held"}
                        </li>
                      ))}
                  </ol>
                </>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
