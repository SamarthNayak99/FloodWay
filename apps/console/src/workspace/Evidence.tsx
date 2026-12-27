import { useState } from "react";
import {
  type Access,
  type DeskState,
  place,
  road,
  roadState,
  title,
  clock,
} from "./model";
import { observationAge } from "../observationAge";

export default function Evidence({
  state,
  access,
  edge,
  inspect,
  close,
}: {
  state: DeskState;
  access?: Access;
  edge: string;
  inspect: (id: string) => void;
  close: () => void;
}) {
  const { role, d, commit, locked } = state;
  const [reason, set] = useState(""),
    [minutes, advance] = useState(60);
  const segment = d.edges.find((e) => e.id === edge);
  if (!segment) return <p>Select a road to view evidence.</p>;
  const status = roadState(d, segment),
    history = (d.evidence ?? [])
      .filter(
        (e) =>
          e.edge_id === edge &&
          Date.parse(e.ingested_at) <= Date.parse(d.clock) &&
          Date.parse(e.captured_at) <= Date.parse(d.clock),
      )
      .reverse();
  const layer =
    access?.layer &&
    Date.parse(access.layer.available_at) <= Date.parse(d.clock)
      ? access.layer
      : null;
  const signal = layer?.signals.find((s) => s.edge === edge);
  const affected = d.requests.filter(
    (r) =>
      !["received", "cancelled"].includes(d.deliveries[r.id]?.state) &&
      d.deliveries[r.id]?.remaining?.includes(edge),
  );
  const already = history.some(
    (h) =>
      h.source === "radar" &&
      layer &&
      Date.parse(h.captured_at) === Date.parse(layer.captured_at),
  );
  async function submit(action: string) {
    if (
      !window.confirm(
        title(action) +
          " on " +
          road(d, segment!) +
          " at revision " +
          d.version +
          "?",
      )
    )
      return;
    const success = await commit({
      action,
      edge_id: edge,
      reason: reason.trim(),
      ...(action === "report" ? { warning: true } : {}),
    });
    if (success) set("");
  }
  return (
    <div className="panel-content">
      <div className="row">
        <span className="eyebrow">Road evidence</span>
        <button className="link" onClick={close}>
          Back to trip
        </button>
      </div>
      <label>
        Segment
        <select
          aria-label="Segment"
          value={edge}
          onChange={(e) => {
            inspect(e.target.value);
            set("");
          }}
        >
          {d.edges.map((e) => (
            <option value={e.id} key={e.id}>
              {road(d, e)} · {title(e.id)}
            </option>
          ))}
        </select>
      </label>
      <div className="row wrap">
        <span className={"badge " + status}>{title(status)}</span>
        <span className="muted">
          {segment.boundary
            ? "Boundary uncertain"
            : segment.bridge
              ? "One-way bridge"
              : "One-way road"}
        </span>
      </div>
      <div className="note">
        <b>Trips using this segment</b>
        <p>
          {affected.map((r) => place(d, r.destination)).join(", ") ||
            "No active trips"}
        </p>
      </div>
      <section className="group">
        <h3>Water observations</h3>
        {layer ? (
          <>
            <p>{layer.source}</p>
            <b>{signal ? title(signal.reason) : "No water signal"}</b>
            <p>
              Captured {clock(layer.captured_at)}
              <br />
              Available {clock(layer.available_at)}
            </p>
            {role === "analyst" && signal?.warning && (
              <button
                disabled={already || locked}
                className="primary"
                onClick={() => commit({}, "screen/" + encodeURIComponent(edge))}
              >
                {already ? "Warning recorded" : "Import warning"}
              </button>
            )}
          </>
        ) : (
          <p>
            {access
              ? "No radar available at this exercise time."
              : "Evidence unavailable for this revision."}
          </p>
        )}
        {role === "analyst" && (
          <details>
            <summary>Advance exercise clock</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  window.confirm(
                    "Advance the current exercise by " +
                      minutes +
                      " minutes? Verifications may expire.",
                  )
                )
                  void commit({ action: "replay", minutes });
              }}
            >
              <label>
                Minutes
                <input
                  required
                  type="number"
                  min="1"
                  max="1440"
                  value={minutes || ""}
                  onChange={(e) => advance(Number(e.target.value))}
                />
              </label>
              <button className="secondary" disabled={locked}>
                Advance time
              </button>
            </form>
          </details>
        )}
      </section>
      {role !== "analyst" && (
        <section className="group">
          <h3>Record a decision</h3>
          {role === "authority" && status === "closed" && (
            <p>
              Withdrawal leaves this segment under review until a fresh
              inspection.
            </p>
          )}
          <label>
            Reason
            <textarea
              maxLength={160}
              rows={2}
              value={reason}
              onChange={(e) => set(e.target.value)}
              placeholder="Describe this exercise observation"
            />
          </label>
          <div className="actions">
            {role === "authority" ? (
              <button
                className={status === "closed" ? "primary" : "danger"}
                disabled={locked || !reason.trim()}
                onClick={() =>
                  submit(status === "closed" ? "withdraw" : "close")
                }
              >
                {status === "closed" ? "Withdraw closure" : "Close road"}
              </button>
            ) : (
              <>
                {role === "inspector" && (
                  <button
                    className="primary"
                    disabled={
                      locked ||
                      !reason.trim() ||
                      status === "closed" ||
                      segment.boundary
                    }
                    onClick={() => submit("verify")}
                  >
                    Verify inspection
                  </button>
                )}
                <button
                  className="secondary"
                  disabled={locked || !reason.trim()}
                  onClick={() => submit("report")}
                >
                  Report warning
                </button>
              </>
            )}
          </div>
        </section>
      )}
      <section className="group">
        <h3>Observation history</h3>
        {!history.length && <p>No recorded observations.</p>}
        {history.map((event, i) => (
          <article className="event" key={event.ingested_at + i}>
            <strong>
              {title(event.action ?? "report")} · {event.observer}
            </strong>
            <p>{event.reason}</p>
            <small>
              {title(event.source)} ·{" "}
              {observationAge(event.captured_at, d.clock)}
              <br />
              Captured {clock(event.captured_at)}
              <br />
              Recorded {clock(event.ingested_at)}
              {event.expires_at && (
                <>
                  <br />
                  Expiry {clock(event.expires_at)}
                </>
              )}
            </small>
          </article>
        ))}
      </section>
    </div>
  );
}
