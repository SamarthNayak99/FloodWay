import { useEffect, useState } from "react";
import { api } from "./district";

type AccessRevision = {
  version: number;
  clock: string;
  from_depot: number;
  to_depot: number;
  from_hospital: number;
  to_hospital: number;
  received: number;
  water_kits: number;
  layer_available: boolean;
};
export type History = {
  simulated: true;
  version: number;
  history: AccessRevision[];
};

function exportHistory(result: History) {
  const rows = result.history.map((row) =>
    [
      row.version,
      new Date(row.clock).toISOString(),
      row.from_depot,
      row.to_depot,
      row.from_hospital,
      row.to_hospital,
      row.received,
      row.water_kits,
      row.layer_available,
    ].join(","),
  );
  const header =
    "revision,exercise_time_utc,from_depot,to_depot,from_hospital,to_hospital,completed_deliveries,kits_in_stock,radar_available";
  const csv = [header, ...rows].join("\r\n");
  const url = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "floodway-simulation-through-" + result.version + ".csv";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AccessHistory({
  token,
  version,
  onHistory,
  onReplay,
}: {
  token: string;
  version: number;
  onReplay: (version: number) => void;
  onHistory: (history: History | undefined) => void;
}) {
  const [result, setResult] = useState<History>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState(false);

  useEffect(() => {
    let current = true;
    onHistory(undefined);
    api<History>(token, "replay/access?version=" + version)
      .then((value) => {
        if (!current) return;
        if (value.simulated !== true || value.version !== version)
          throw new Error("Unexpected history revision");
        setResult(value);
        onHistory(value);
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [token, version, onHistory, attempt]);

  const peak = Math.max(
    1,
    ...(result?.history.map((row) => row.to_hospital) ?? []),
  );
  const first = result?.history[0];
  const last = result?.history.at(-1);
  const delta = (value: number) => (value > 0 ? "+" + value : String(value));

  return (
    <section>
      <h2>Accessibility history</h2>
      {error ? (
        <div role="alert">
          Accessibility history unavailable.{" "}
          <button
            onClick={() => {
              setError(false);
              retry((n) => n + 1);
            }}
          >
            Retry history
          </button>
        </div>
      ) : !result ? (
        <p role="status">Loading accessibility history…</p>
      ) : (
        <>
          <p>
            Showing {result.history.length} simulated revisions through revision{" "}
            {version}. Directional access counts are in people.
          </p>
          {first && last && first.version !== last.version && (
            <div className="history-change">
              <strong>
                Change from revision {first.version} to {last.version}
              </strong>
              <dl>
                <div>
                  <dt>People reachable from depot</dt>
                  <dd>{delta(last.from_depot - first.from_depot)}</dd>
                </div>
                <div>
                  <dt>People reaching hospital</dt>
                  <dd>{delta(last.to_hospital - first.to_hospital)}</dd>
                </div>
                <div>
                  <dt>Completed deliveries</dt>
                  <dd>{delta(last.received - first.received)}</dd>
                </div>
                <div>
                  <dt>Water kits in stock</dt>
                  <dd>{delta(last.water_kits - first.water_kits)}</dd>
                </div>
              </dl>
            </div>
          )}
          {first && last && first.version !== last.version && (
            <figure className="ops-trend">
              <figcaption>
                People reaching hospital · Select a revision to replay
              </figcaption>
              <div className="ops-bars">
                {result.history.map((row) => (
                  <button
                    key={row.version}
                    type="button"
                    onClick={() => onReplay(row.version)}
                    aria-label={
                      "Replay revision " +
                      row.version +
                      " · " +
                      row.to_hospital +
                      " people reaching hospital"
                    }
                    title={
                      "Revision " +
                      row.version +
                      " · " +
                      row.to_hospital +
                      " people"
                    }
                  >
                    <span
                      style={{ height: (row.to_hospital / peak) * 100 + "%" }}
                    />
                    <b>{row.version}</b>
                  </button>
                ))}
              </div>
            </figure>
          )}
          <button onClick={() => exportHistory(result)}>
            Download history CSV
          </button>
          <div
            className="history-scroll"
            role="region"
            aria-label="Accessibility history by revision"
            tabIndex={0}
          >
            <table aria-label="Simulated accessibility history">
              <thead>
                <tr>
                  <th scope="col">Revision</th>
                  <th scope="col">Exercise time</th>
                  <th scope="col">From depot</th>
                  <th scope="col">To depot</th>
                  <th scope="col">From hospital</th>
                  <th scope="col">To hospital</th>
                  <th scope="col">Completed deliveries</th>
                  <th scope="col">Kits in stock</th>
                  <th scope="col">Radar</th>
                </tr>
              </thead>
              <tbody>
                {result.history.map((row) => (
                  <tr key={row.version}>
                    <th scope="row">{row.version}</th>
                    <td>
                      <time dateTime={row.clock}>
                        {new Date(row.clock)
                          .toISOString()
                          .replace("T", " ")
                          .slice(0, 19)}{" "}
                        UTC
                      </time>
                    </td>
                    <td>{row.from_depot}</td>
                    <td>{row.to_depot}</td>
                    <td>{row.from_hospital}</td>
                    <td>{row.to_hospital}</td>
                    <td>{row.received}</td>
                    <td>{row.water_kits}</td>
                    <td>{row.layer_available ? "Available" : "Unavailable"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
