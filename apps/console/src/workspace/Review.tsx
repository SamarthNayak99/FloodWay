import { useState } from "react";
import AccessHistory, { type History } from "../AccessHistory";
import type { District } from "../district";
import {
  type Access,
  type Fleet,
  type DeskState,
  useRead,
  title,
  place,
  clock,
  stock,
} from "./model";

export function FleetView({
  state,
  choose,
}: {
  state: DeskState;
  choose: (id: string) => void;
}) {
  const { token, d, epoch } = state;
  const priority = useRead<Fleet>(token, "fleet", d.version, epoch);
  const nearest = useRead<Fleet>(
    token,
    "fleet?baseline=true",
    d.version,
    epoch,
  );
  const access = useRead<Access>(token, "access", d.version, epoch);
  function name(id: string) {
    return place(d, d.requests.find((r) => r.id === id)?.destination);
  }
  const comparison =
    priority.data && nearest.data
      ? nearest.data.unmet_urgent_kits - priority.data.unmet_urgent_kits
      : null;
  return (
    <div className="reports">
      <div className="report-heading">
        <div>
          <p className="eyebrow">
            Revision {d.version} · {stock(d).free} kits free
          </p>
          <h1>Fleet comparison</h1>
        </div>
        <p>Proposals only. Approval reserves stock.</p>
      </div>
      {comparison !== null && (
        <p className="note">
          {comparison === 0
            ? "Both proposals leave the same number of urgent kits unmet."
            : Math.abs(comparison) +
              " fewer urgent kits unmet with " +
              (comparison > 0 ? "priority first." : "nearest first.")}
        </p>
      )}
      <div className="report-grid">
        {[priority, nearest].map((r, i) => (
          <section className="sheet" key={i}>
            <h2>{!i ? "Priority first" : "Nearest first"}</h2>
            {r.data ? (
              <>
                <span
                  className={
                    "badge " + (r.data.status.includes("timeout") ? "held" : "")
                  }
                >
                  {title(r.data.status)}
                </span>
                <dl className="stock">
                  <div>
                    <dt>Unmet P1 kits</dt>
                    <dd>{r.data.unmet_urgent_kits}</dd>
                  </div>
                  <div>
                    <dt>Travel</dt>
                    <dd>{r.data.travel_minutes} min</dd>
                  </div>
                  <div>
                    <dt>Solver</dt>
                    <dd>{r.data.runtime_ms.toFixed(1)} ms</dd>
                  </div>
                </dl>
                <h3>Suggested assignments</h3>
                {r.data.assignments.length === 0 && (
                  <p>No feasible assignments.</p>
                )}
                {r.data.assignments.map((a) => (
                  <button
                    className="road-row"
                    key={a.request_id}
                    onClick={() => choose(a.request_id)}
                  >
                    <b>
                      {name(a.request_id)} · {a.kits} kits
                    </b>
                    <small>
                      {title(a.truck_id)} · {a.minutes} min ·{" "}
                      {a.edges.map(title).join(" → ")}
                    </small>
                  </button>
                ))}
                <h3>Unallocated</h3>
                {!Object.keys(r.data.unallocated).length && (
                  <p>No unallocated requests.</p>
                )}
                {Object.entries(r.data.unallocated).map(([id, item]) => (
                  <button
                    className="road-row"
                    key={id}
                    onClick={() => choose(id)}
                  >
                    {name(id)} · {item.kits} kits
                    <small>{title(item.reason)}</small>
                  </button>
                ))}
              </>
            ) : (
              <p>{r.error ?? "Calculating proposal…"}</p>
            )}
          </section>
        ))}
      </div>
      <section className="sheet">
        <h2>Directed access</h2>
        <p>
          Counts describe reachable people in the exercise. Opposite directions
          can differ.
        </p>
        {access.data ? (
          <>
            <dl className="stock">
              {Object.entries(access.data.access).map(([key, v]) => (
                <div key={key}>
                  <dt>{title(key)}</dt>
                  <dd>{v.people}</dd>
                </div>
              ))}
            </dl>
            <h3>Inspections</h3>
            {access.data.inspections.map((r) => (
              <p key={r.edge}>
                {title(r.edge)} · {r.reason} · potential access for {r.people}{" "}
                people
              </p>
            ))}
          </>
        ) : (
          <p>{access.error ?? "Loading access…"}</p>
        )}
      </section>
    </div>
  );
}
export function Review({ state }: { state: DeskState }) {
  const { token, d, epoch } = state;
  const [selected, select] = useState<number | null>(null),
    [history, setHistory] = useState<History>();
  const version = selected ?? d.version;
  const replay = useRead<District>(
    token,
    "replay?version=" + version,
    version,
    epoch,
  );
  const fleet = useRead<Fleet>(token, "fleet", d.version, epoch);
  const access = useRead<Access>(token, "access", d.version, epoch);
  const snapshot = replay.data;
  const complete =
    !!snapshot && !!access.data && !!fleet.data && history?.version === version;
  function download() {
    if (!snapshot || !complete) return;
    const report = {
      simulated: true,
      current: {
        revision: d.version,
        clock: d.clock,
        access: access.data,
        fleet: fleet.data,
      },
      history,
      replay: {
        revision: version,
        clock: snapshot.clock,
        inventory: snapshot.inventory,
      },
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "floodway-exercise-report.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="reports">
      <div className="report-heading">
        <div>
          <p className="eyebrow">Read-only · Exercise history</p>
          <h1>Review a decision</h1>
        </div>
        <div className="row wrap report-controls">
          <button
            className="secondary"
            disabled={!complete}
            onClick={() => window.print()}
          >
            Print summary
          </button>
          <button className="primary" disabled={!complete} onClick={download}>
            Export exercise report
          </button>
        </div>
      </div>
      {(fleet.error || access.error) && (
        <p role="alert" className="note warn">
          Current comparison is incomplete. {fleet.error || access.error} Report
          export is paused.
        </p>
      )}
      <section className="sheet">
        <div className="row wrap">
          <h2>
            Revision {version} of {d.version}
          </h2>
          <button className="link" onClick={() => select(null)}>
            Return to current
          </button>
        </div>
        <div className="row scrubber">
          <button
            className="secondary"
            disabled={version <= 1}
            onClick={() => select(version - 1)}
          >
            Previous
          </button>
          <input
            type="range"
            aria-label="Replay revision"
            min="1"
            max={d.version}
            value={version}
            onChange={(e) => select(Number(e.target.value))}
          />
          <button
            className="secondary"
            disabled={version >= d.version}
            onClick={() => select(version + 1)}
          >
            Next
          </button>
        </div>
        {snapshot ? (
          <>
            <p>{clock(snapshot.clock)} · Historical snapshot</p>
            <dl className="stock">
              {[
                ["Recorded kits", snapshot.inventory.water_kits],
                ["Reserved", stock(snapshot).reserved],
                [
                  "Completed",
                  Object.values(snapshot.deliveries).filter(
                    (t) => t.state === "received",
                  ).length,
                ],
                [
                  "On hold",
                  Object.values(snapshot.deliveries).filter(
                    (t) => t.state === "held",
                  ).length,
                ],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            <div className="report-grid">
              <section>
                <h3>Requests at v{version}</h3>
                {snapshot.requests.map((r) => (
                  <p key={r.id}>
                    {place(snapshot, r.destination)} · {r.kits} kits ·{" "}
                    {title(snapshot.deliveries[r.id].state)}
                  </p>
                ))}
              </section>
              <section>
                <h3>Road exceptions at v{version}</h3>
                {snapshot.edges
                  .filter(
                    (e) => snapshot.statuses[e.id] !== "verified" || e.boundary,
                  )
                  .map((e) => (
                    <p key={e.id}>
                      {title(e.id)} ·{" "}
                      {e.boundary
                        ? "Boundary uncertain"
                        : title(snapshot.statuses[e.id])}
                    </p>
                  ))}
              </section>
            </div>
          </>
        ) : (
          <p>{replay.error ?? "Retrieving snapshot…"}</p>
        )}
      </section>
      <div className="sheet">
        <AccessHistory
          key={version + "-" + epoch}
          token={token}
          version={version}
          onHistory={setHistory}
        />
      </div>
    </div>
  );
}
