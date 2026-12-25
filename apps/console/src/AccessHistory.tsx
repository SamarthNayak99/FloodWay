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

export default function AccessHistory({
  token,
  version,
  onHistory,
}: {
  token: string;
  version: number;
  onHistory: (history: History | undefined) => void;
}) {
  const [result, setResult] = useState<History>();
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
  }, [token, version, onHistory]);

  return (
    <section>
      <h2>Accessibility history</h2>
      {error ? (
        <p role="alert">Accessibility history unavailable.</p>
      ) : !result ? (
        <p role="status">Loading accessibility history…</p>
      ) : (
        <>
          <p>
            Showing {result.history.length} simulated revisions through revision{" "}
            {version}. Directional access counts are in people.
          </p>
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
