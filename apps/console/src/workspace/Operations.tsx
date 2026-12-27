import MapBoundary from "./MapBoundary";
import {
  lazy,
  Suspense,
  useState,
  useRef,
  useEffect,
  type FormEvent,
} from "react";
import {
  type DeskState,
  type Access,
  type Options,
  type Audit,
  useRead,
  place,
  title,
  roadState,
  road,
  stock,
} from "./model";
import type { District } from "../district";
import Evidence from "./Evidence";
const Network = lazy(() => import("./Network"));
type Props = {
  state: DeskState;
  request: string;
  choose: (id: string) => void;
  truck: string;
  assign: (id: string) => void;
  edge: string;
  inspect: (id: string) => void;
};
function NewRequest({
  state,
  done,
}: {
  state: DeskState;
  done: (id?: string) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget),
      id = crypto.randomUUID();
    const result = await state.commit({
      action: "request",
      request_id: id,
      kits: Number(data.get("kits")),
      priority: Number(data.get("priority")),
      destination: data.get("destination"),
    });
    if (result) done(id);
  }
  return (
    <dialog
      className="request-dialog"
      ref={modal}
      onCancel={() => done()}
      aria-labelledby="new-title"
    >
      <form onSubmit={add}>
        <div className="row">
          <h2 id="new-title">New request</h2>
          <button className="link" type="button" onClick={() => done()}>
            Close
          </button>
        </div>
        <label>
          Destination
          <select name="destination" required>
            {state.d.locations
              .filter((l) =>
                ["shelter", "hospital", "village"].includes(l.kind),
              )
              .map((l) => (
                <option value={l.id} key={l.id}>
                  {l.name}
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
            min={1}
            max={1000000}
            defaultValue={80}
          />
        </label>
        <label>
          Priority (1 is highest)
          <input
            name="priority"
            type="number"
            required
            min={1}
            max={1000000}
            defaultValue={1}
          />
        </label>
        {state.failure && <p role="alert">{state.failure}</p>}
        {state.pending && (
          <p role="alert">
            Outcome unknown. Close and retry the original operation.
          </p>
        )}
        <button className="primary" disabled={state.locked}>
          Create request
        </button>
      </form>
    </dialog>
  );
}
function Timeline({
  audit,
  d,
  id,
}: {
  audit: Audit[];
  d: District;
  id: string;
}) {
  const rows = audit.filter(
    (a) =>
      a.version <= d.version &&
      (a.after_state.request === id ||
        (a.after_state.holds?.includes(id) &&
          !a.before_state.holds?.includes(id))),
  );
  return (
    <details className="timeline">
      <summary>Delivery timeline · {rows.length}</summary>
      {!rows.length && <p>Initial request. No actions yet.</p>}
      <ol>
        {rows.reverse().map((a) => (
          <li key={a.version}>
            <b>
              v{a.version} · {title(a.reason)}
            </b>
            <br />
            {title(a.actor)} ·{" "}
            {a.after_state.request === id ? a.after_state.state : "held"}
            {a.after_state.edge && " · " + title(a.after_state.edge)}
          </li>
        ))}
      </ol>
    </details>
  );
}
function Reconcile({ state, id }: { state: DeskState; id: string }) {
  const { d } = state,
    trip = d.deliveries[id];
  const [reason, set] = useState("");
  if (trip.followup_id)
    return (
      <div className="note">Follow-up request created · {trip.followup_id}</div>
    );
  if (d.custody_policy !== "truck-v1" || !trip.loaded)
    return (
      <div className="note warn">
        {trip.outstanding} kits outstanding. Follow-up required.
      </div>
    );
  async function resolve(resolution: string) {
    if (
      !window.confirm(
        "Record " +
          resolution +
          " of " +
          trip.outstanding +
          " kits and create a linked follow-up?",
      )
    )
      return;
    await state.commit({
      action: "reconcile",
      request_id: id,
      resolution,
      reason: reason.trim(),
      followup_id: crypto.randomUUID(),
      confirm: true,
    });
  }
  return (
    <div className="note warn">
      <strong>{trip.outstanding} kits in truck custody</strong>
      <p>
        The driver can confirm the balance at destination. Document an exception
        only if the balance cannot be delivered.
      </p>
      <details>
        <summary>Reconcile balance</summary>
        <label>
          Reason
          <textarea
            value={reason}
            onChange={(e) => set(e.target.value)}
            maxLength={160}
          />
        </label>
        {trip.location === "depot" && (
          <button
            disabled={state.locked || !reason.trim()}
            className="secondary"
            onClick={() => resolve("return")}
          >
            Record confirmed return
          </button>
        )}
        <button
          disabled={state.locked || !reason.trim()}
          className="danger"
          onClick={() => resolve("loss")}
        >
          Record loss and create follow-up
        </button>
      </details>
    </div>
  );
}
function finished(d: District, id: string) {
  const trip = d.deliveries[id];
  return !!trip?.followup_id || ["received", "cancelled"].includes(trip?.state);
}
export default function Operations({
  state,
  request,
  choose,
  truck,
  assign,
  edge,
  inspect,
}: Props) {
  const { d, token, role, epoch, locked, commit } = state;
  const [q, search] = useState(""),
    [filter, show] = useState("open"),
    [newRequest, create] = useState(false);
  const [preview, previewRoute] = useState(0),
    [pane, focus] = useState(
      ["inspector", "analyst", "authority"].includes(role)
        ? "Details"
        : "Queue",
    );
  const [directory, list] = useState(false),
    [site, locate] = useState("");
  const rd = useRead<Access>(token, "access", d.version, epoch),
    access = rd.data;
  const trail = useRead<Audit[]>(
    token,
    role === "coordinator" ? "audit" : null,
    d.version,
    epoch,
  );
  const selected = d.requests.find((r) => r.id === request) ?? d.requests[0];
  const id = selected?.id ?? "",
    trip = d.deliveries[id],
    hold = d.reservations[id],
    last = trip?.plans.at(-1);
  const vehicle =
    d.vehicles.find(
      (v) => v.id === (hold?.truck_id || truck || trip?.truck_id),
    ) ?? d.vehicles[0];
  const source = vehicle?.location,
    target = selected?.destination;
  const done = finished(d, id);
  const query =
    source && target && !done && trip?.state !== "partial"
      ? "routes?" + new URLSearchParams({ source, target })
      : null;
  const options = useRead<Options>(token, query, d.version, epoch);
  const routes = options.data?.routes ?? [],
    route = routes[preview] ?? routes[0];
  useEffect(() => previewRoute(0), [id, source, d.version, truck]);
  const { recorded, reserved, free } = stock(d);
  const coordinator = role === "coordinator",
    roadRole = ["inspector", "analyst", "authority"].includes(role);
  const blocked =
    (trip?.remaining ?? last?.edges ?? []).find(
      (k) => d.statuses[k] !== "verified",
    ) ?? options.data?.unresolved?.[0];
  const roads = [...d.edges].sort((a, b) => {
    function rank(segment: typeof a) {
      const status = roadState(d, segment);
      if (status === "closed") return 0;
      if (status === "review") return 1;
      if (
        role === "analyst" &&
        access?.layer?.signals.some((s) => s.edge === segment.id && s.warning)
      )
        return 2;
      return status === "unknown" ? 3 : 4;
    }
    return rank(a) - rank(b);
  });
  const evidenceId =
    blocked ??
    access?.layer?.signals.find((s) => s.warning)?.edge ??
    route?.edges.at(-1) ??
    d.edges[0]?.id;
  const [roadMode, setRoadMode] = useState(roadRole);
  const [roadQueue, setQueue] = useState(roadRole);
  const viewing =
    edge || (roadMode ? (role === "analyst" ? evidenceId : roads[0]?.id) : "");
  const roadRows = roads.filter((e) =>
    (road(d, e) + " " + e.id + " " + roadState(d, e))
      .toLowerCase()
      .includes(q.toLowerCase().trim()),
  );
  const [collapsed, collapse] = useState(false);
  const drawerToggle = useRef<HTMLButtonElement>(null);
  function closeDetails() {
    collapse(true);
    requestAnimationFrame(() => drawerToggle.current?.focus());
  }
  function showDetails() {
    collapse(false);
    focus("Details");
  }
  function viewRoad(id: string) {
    inspect(id);
    setRoadMode(true);
    showDetails();
  }
  function select(id: string) {
    choose(id);
    setRoadMode(false);
    showDetails();
    locate("");
  }
  function pin(siteId: string) {
    locate(siteId);
    const r =
      d.requests.find((r) => r.destination === siteId && !finished(d, r.id)) ??
      d.requests.find((r) => r.destination === siteId);
    if (r) {
      collapse(false);
      choose(r.id);
      setRoadMode(false);
      show(finished(d, r.id) ? "done" : "open");
      search("");
    } else list(true);
  }
  const active = d.requests.filter((r) => !finished(d, r.id));
  const rows = d.requests
    .filter(
      (r) =>
        (filter === "all" ||
          (filter === "done"
            ? finished(d, r.id)
            : filter === "held"
              ? d.deliveries[r.id]?.state === "held"
              : !finished(d, r.id))) &&
        (place(d, r.destination) + " " + r.id)
          .toLowerCase()
          .includes(q.toLowerCase().trim()),
    )
    .sort(
      (a, b) =>
        Number(d.deliveries[b.id]?.state === "held") -
          Number(d.deliveries[a.id]?.state === "held") ||
        a.priority - b.priority ||
        a.id.localeCompare(b.id),
    );
  const busyTruck = Object.entries(d.reservations).some(
    ([key, r]) => r.truck_id === vehicle?.id && key !== id,
  );
  const blocker = !vehicle
    ? "No assigned truck."
    : !hold && source !== "depot"
      ? "New loads require a truck at West store."
      : busyTruck
        ? "Truck already reserved."
        : selected?.kits > vehicle.capacity
          ? "Truck capacity is " + vehicle.capacity + " kits."
          : !hold && free !== undefined && selected?.kits > free
            ? selected.kits - free + " more kits needed."
            : undefined;
  const matches =
    last &&
    vehicle?.id === last.truck_id &&
    routes[0]?.minutes === last.minutes &&
    routes[0]?.edges.join("/") === last.edges.join("/");
  const canPlan = trip && ["held", "planned", "requested"].includes(trip.state);
  const noPlan =
    locked || !access || !options.data || !!blocker || !routes[0]?.edges.length;
  return (
    <div
      className={
        "operations pane-" +
        pane.toLowerCase() +
        (collapsed ? " collapsed" : "")
      }
    >
      <button
        ref={drawerToggle}
        className="drawer-open secondary"
        onClick={showDetails}
      >
        Show details · {place(d, target)}
      </button>
      <div className="switcher">
        {["Queue", "Map", "Details"].map((view) => (
          <button
            key={view}
            aria-pressed={pane === view}
            onClick={() => focus(view)}
          >
            {view}
          </button>
        ))}
        <strong>{place(d, target)}</strong>
      </div>
      <section
        className="queue panel"
        aria-label={roadQueue ? "Road queue" : "Request queue"}
      >
        {roadRole && (
          <div className="segments queue-type">
            {["Roads", "Requests"].map((name, i) => (
              <button
                key={name}
                aria-pressed={roadQueue === (i === 0)}
                onClick={() => {
                  setQueue(i === 0);
                  search("");
                }}
              >
                {name}
              </button>
            ))}
          </div>
        )}
        {roadQueue ? (
          <>
            <div className="queue-tools">
              <div className="row">
                <h2>Road evidence</h2>
                <span className="muted">{roads.length} roads</span>
              </div>
              <input
                type="search"
                aria-label="Search roads"
                placeholder="Road, location or status"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
            </div>
            <div className="queue-list">
              {roadRows.map((e) => {
                const status = roadState(d, e);
                return (
                  <button
                    key={e.id}
                    className="queue-row"
                    aria-pressed={viewing === e.id}
                    onClick={() => viewRoad(e.id)}
                  >
                    <span className="row">
                      <strong>{title(e.id)}</strong>
                      <span className={"badge " + status}>{title(status)}</span>
                    </span>
                    <span className="road-direction">{road(d, e)}</span>
                    {access?.layer?.signals.some(
                      (s) => s.edge === e.id && s.warning,
                    ) && <small>Water signal · requires review</small>}
                  </button>
                );
              })}
              {!roadRows.length && <p className="empty">No matching roads.</p>}
            </div>
          </>
        ) : (
          <>
            <div className="queue-tools">
              <div className="row">
                <h2>Requests</h2>
                <span className="muted">{active.length} open</span>
              </div>
              <input
                type="search"
                placeholder="Search destinations"
                aria-label="Search destinations"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
              <div className="segments">
                {["open", "held", "done", "all"].map((k) => (
                  <button
                    key={k}
                    aria-pressed={filter === k}
                    onClick={() => show(k)}
                  >
                    {title(k)}
                  </button>
                ))}
              </div>
            </div>
            <div className="queue-list">
              {rows.map((r) => {
                const t = d.deliveries[r.id],
                  reserved = d.reservations[r.id],
                  short = free !== undefined && !reserved ? r.kits - free : 0;
                const inbound = d.edges.filter(
                  (e) => e.target === r.destination,
                );
                const issue = finished(d, r.id)
                  ? t?.state === "received"
                    ? t.received + " delivered"
                    : t?.followup_id
                      ? "Follow-up created"
                      : "Cancelled"
                  : t?.state === "held"
                    ? "Route needs review"
                    : t?.state === "partial"
                      ? t.outstanding + " outstanding"
                      : short > 0 && !finished(d, r.id)
                        ? short + " kits short"
                        : inbound.length && inbound.every((e) => e.boundary)
                          ? "Boundary unresolved"
                          : t?.truck_id
                            ? title(t.truck_id)
                            : "Awaiting assignment";
                return (
                  <button
                    key={r.id}
                    className="queue-row"
                    aria-pressed={r.id === id}
                    onClick={() => select(r.id)}
                  >
                    <span className="row">
                      <strong>{place(d, r.destination)}</strong>
                      <span className={"badge " + t?.state}>
                        {title(t?.state ?? "requested")}
                      </span>
                    </span>
                    <span className="qty">
                      P{r.priority} <span>·</span> {r.kits} kits
                    </span>
                    <span className="row-meta">{issue}</span>
                  </button>
                );
              })}
              {!rows.length && <p className="empty">No matching requests.</p>}
            </div>
          </>
        )}
        <div className="queue-foot">
          {coordinator && (
            <button
              className="primary"
              onClick={() => create(true)}
              disabled={locked}
            >
              ＋ New request
            </button>
          )}
          <button
            className="secondary"
            onClick={() => {
              list(!directory);
              focus("Map");
            }}
          >
            {directory ? "Close directory" : "Location directory"}
          </button>
        </div>
      </section>
      <section className="map-area" aria-label="District network">
        <MapBoundary
          fallback={
            <div className="empty">
              <p role="alert">
                Map unavailable. Delivery controls are still active.
              </p>
              <button className="secondary" onClick={() => list(true)}>
                Open directory
              </button>
            </div>
          }
        >
          <Suspense fallback={<p className="empty">Preparing exercise map…</p>}>
            <Network
              d={d}
              access={access}
              route={route}
              selected={site || target}
              inspect={viewRoad}
              edge={viewing}
              pin={pin}
              preview={preview > 0}
              error={rd.error}
            />
          </Suspense>
        </MapBoundary>
        {directory && (
          <div className="directory">
            <div className="row">
              <h3>District locations</h3>
              <button className="link" onClick={() => list(false)}>
                Close
              </button>
            </div>
            <table aria-label="District locations">
              <tbody>
                {d.locations.map((l) => (
                  <tr key={l.id}>
                    <th>
                      <button
                        className="link"
                        aria-pressed={l.id === (site || target)}
                        onClick={() => pin(l.id)}
                      >
                        {l.name}
                      </button>
                    </th>
                    <td>{title(l.kind)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3>Last reported positions</h3>
            {d.vehicles.map((v) => (
              <p key={v.id}>
                {title(v.id)} · {place(d, v.location)}
              </p>
            ))}
            <h3>Directed segments</h3>
            {d.edges.map((e) => (
              <button
                className="road-row"
                key={e.id}
                onClick={() => {
                  viewRoad(e.id);
                  list(false);
                }}
              >
                {road(d, e)}
                <small>
                  {title(e.id)} · {roadState(d, e)}
                </small>
              </button>
            ))}
          </div>
        )}
      </section>
      <aside
        className="inspector panel"
        aria-label="Decision panel"
        onKeyDown={(e) => {
          if (
            e.key === "Escape" &&
            window.matchMedia("(min-width:960px) and (max-width:1279px)")
              .matches
          )
            closeDetails();
        }}
      >
        <button className="drawer-close link" onClick={closeDetails}>
          Close details
        </button>
        {viewing ? (
          <Evidence
            key={viewing}
            {...{ state, access, edge: viewing, inspect }}
            close={() => {
              setRoadMode(false);
              inspect("");
            }}
          />
        ) : !trip || !selected ? (
          <div className="panel-content">
            <h2>No selected delivery</h2>
            <p>
              {role === "driver"
                ? "No trips assigned."
                : "Choose a request to begin."}
            </p>
            {evidenceId && (
              <button className="link" onClick={() => viewRoad(evidenceId)}>
                Road evidence
              </button>
            )}
          </div>
        ) : (
          <div className="panel-content" key={id}>
            <div className="row">
              <span className="eyebrow" title={id}>
                {id.startsWith("request-")
                  ? title(id)
                  : "Request " + id.slice(0, 8)}{" "}
                &nbsp; / &nbsp; P{selected.priority}
              </span>
              <span className={"badge " + trip.state}>{title(trip.state)}</span>
            </div>
            <h1>{place(d, target)}</h1>
            <p className="trip-qty">
              {selected.kits} water kits · {trip.received} received
            </p>
            {trip.state === "held" && (
              <div className="note warn">
                <strong>Held for road review</strong>
                <p>
                  {blocked
                    ? title(blocked) +
                      " · " +
                      (d.statuses[blocked] ?? "unresolved") +
                      ". "
                    : ""}
                  Check access from {place(d, source)} before continuing.{" "}
                  {hold?.kits ?? 0} reserved.
                </p>
              </div>
            )}
            {trip.state === "partial" && coordinator && (
              <Reconcile state={state} id={id} />
            )}
            {!done && trip.state !== "partial" && (
              <>
                {coordinator ? (
                  <label>
                    Vehicle
                    <select
                      value={vehicle?.id ?? ""}
                      onChange={(e) => assign(e.target.value)}
                      disabled={!canPlan || !!hold || locked}
                    >
                      {d.vehicles.map((v) => (
                        <option key={v.id} value={v.id}>
                          {title(v.id)} · {v.capacity} kits ·{" "}
                          {place(d, v.location)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p>{vehicle ? title(vehicle.id) : "No vehicle"}</p>
                )}
                {blocker && coordinator && <p className="problem">{blocker}</p>}
                <section className="group">
                  <div className="row">
                    <h3>From {place(d, source)}</h3>
                    {options.data && <small>{routes.length} eligible</small>}
                  </div>
                  {options.error ? (
                    <p className="problem">{options.error}</p>
                  ) : !options.data ? (
                    <p>Checking routes…</p>
                  ) : !routes.length ? (
                    <p className="problem">
                      {target === source
                        ? "At destination. Awaiting receipt."
                        : "No verified route from " + place(d, source) + "."}
                    </p>
                  ) : (
                    routes.map((r, i) => (
                      <button
                        key={r.edges.join("/")}
                        className="route"
                        aria-pressed={route === r}
                        onClick={() => previewRoute(i)}
                      >
                        <span className="row">
                          <b>{i ? "Alternative · preview" : "Recommended"}</b>
                          <strong>{r.minutes} min</strong>
                        </span>
                        <span>{r.edges.map((e) => title(e)).join(" → ")}</span>
                        {last && last.minutes !== r.minutes && (
                          <small>
                            {r.minutes > last.minutes ? "+" : ""}
                            {r.minutes - last.minutes} min vs last plan
                          </small>
                        )}
                      </button>
                    ))
                  )}
                  {preview > 0 && (
                    <small>
                      Preview only. Planning uses the first eligible route.
                    </small>
                  )}
                  {options.data?.unresolved.map((k) => (
                    <button
                      key={k}
                      className="link blocked"
                      onClick={() => viewRoad(k)}
                    >
                      {title(k)} ·{" "}
                      {d.edges.find((e) => e.id === k)?.boundary
                        ? "boundary uncertain"
                        : d.statuses[k]}
                    </button>
                  ))}
                </section>
              </>
            )}
            {recorded !== undefined && (
              <dl className="stock">
                {[
                  ["Recorded", recorded],
                  ["Reserved", reserved],
                  ["Free", free],
                ].map(([k, n]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{n}</dd>
                  </div>
                ))}
              </dl>
            )}
            {last && (
              <p className="last">
                Last plan · {title(last.truck_id)} · {last.minutes} min
              </p>
            )}
            {rd.error && <p className="problem">{rd.error} Dispatch paused.</p>}
            {evidenceId && (
              <button className="link" onClick={() => viewRoad(evidenceId)}>
                View road evidence →
              </button>
            )}
            {coordinator &&
              (trail.data ? (
                <Timeline audit={trail.data} d={d} id={id} />
              ) : (
                <p>{trail.error ?? "Loading timeline…"}</p>
              ))}
            {coordinator && !done && (
              <div className="actions sticky">
                {canPlan && (trip.state !== "planned" || !matches) && (
                  <button
                    className="primary"
                    disabled={noPlan || preview > 0}
                    onClick={() =>
                      commit({
                        action: "plan",
                        request_id: id,
                        truck_id: vehicle?.id,
                      })
                    }
                  >
                    {trip.state === "held"
                      ? "Replan delivery"
                      : "Plan delivery"}
                  </button>
                )}
                {trip.state === "planned" && matches && (
                  <button
                    className="primary"
                    disabled={noPlan || preview > 0}
                    onClick={() =>
                      commit({ action: "approve", request_id: id })
                    }
                  >
                    Approve plan
                  </button>
                )}
                {["approved", "dispatched"].includes(trip.state) && (
                  <p>
                    {trip.state === "approved"
                      ? "Awaiting driver departure."
                      : "Driver in transit. Confirm checkpoints in the field app."}
                  </p>
                )}
                {!trip.loaded &&
                  (!hold || source === "depot") &&
                  ["requested", "held", "planned", "approved"].includes(
                    trip.state,
                  ) && (
                    <button
                      className="link destructive"
                      disabled={locked}
                      onClick={() => {
                        if (
                          window.confirm(
                            "Cancel the delivery to " +
                              place(d, target) +
                              " and release any unloaded reservation?",
                          )
                        )
                          void commit({ action: "cancel", request_id: id });
                      }}
                    >
                      Cancel delivery
                    </button>
                  )}
              </div>
            )}
          </div>
        )}
      </aside>
      {newRequest && (
        <NewRequest
          state={state}
          done={(id) => {
            create(false);
            if (id) {
              search("");
              show("open");
              select(id);
            }
          }}
        />
      )}
    </div>
  );
}
