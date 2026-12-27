import { useEffect, useState, type FormEvent } from "react";
import { api, getDistrict, type District, type Route } from "./district";

type Audit = {
  reason: string;
  version: number;
  actor: string;
  new_holds?: string[];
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
  const [truck, pick] = useState(d.vehicles[0]?.id ?? "");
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
  const vehicle = d.vehicles.find(
    (t) => t.id === (d.reservations[rid]?.truck_id ?? truck),
  );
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
      if (command?.action === "request") choose(command.request_id);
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
          {d.requests.map((r) => (
            <button
              key={r.id}
              disabled={busy}
              className="request"
              aria-pressed={r.id === rid}
              onClick={() => {
                choose(r.id);
                pick(d.deliveries[r.id].truck_id ?? d.vehicles[0]?.id ?? "");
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
              <h3>Verified routes</h3>
              {display ? (
                <>
                  {display.options.routes.length === 0 && (
                    <p>No verified route from {location(source!)}.</p>
                  )}
                  {display.options.routes.map((route) => (
                    <p key={route.edges.join(",")}>
                      <b>{route.minutes} min</b> · {route.edges.join(" → ")}
                    </p>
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
                  <h3>Delivery timeline</h3>
                  <ol>
                    {display?.audit
                      .filter(
                        (a) =>
                          a.after_state.request === rid ||
                          a.reason === "seed" ||
                          a.new_holds?.includes(rid),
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
