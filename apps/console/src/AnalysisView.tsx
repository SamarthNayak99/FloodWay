import { observationAge } from "./observationAge";
import { useEffect, useRef, useState } from "react";
import { api, type District } from "./district";
import AccessHistory, { type History } from "./AccessHistory";

type Access = {
  version: number;
  access: Record<string, { people: number }>;
  inspections: { edge: string; reason: string; people: number }[];
  layer: null | {
    source: string;
    captured_at: string;
    available_at: string;
    signals: { edge: string; reason: string }[];
  };
};
type Fleet = {
  version: number;
  status: string;
  assignments: { request_id: string; truck_id: string; minutes: number }[];
  unallocated: Record<string, { kits: number; reason: string }>;
};

export default function AnalysisView({
  token,
  district,
}: {
  token: string;
  district: District;
}) {
  const [access, setAccess] = useState<Access>();
  const [fleet, setFleet] = useState<Fleet>();
  const [replay, setReplay] = useState<District>();
  const [history, setHistory] = useState<History>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [fleetReady, setFleetReady] = useState(false);
  const [loadingReplay, setLoadingReplay] = useState(false);
  const [replayError, setReplayError] = useState("");
  const replayRequest = useRef(0);
  useEffect(() => {
    let live = true;
    api<Access>(token, "access")
      .then((value) => {
        if (!live) return;
        if (value.version === district.version) setAccess(value);
        else
          setError(
            "The district changed. Refresh the district in the request desk.",
          );
      })
      .catch(() => {
        if (live) setError("Access analysis unavailable.");
      });
    api<Fleet>(token, "fleet")
      .then((value) => {
        if (!live) return;
        if (value.version === district.version) setFleet(value);
        else
          setError(
            "The district changed. Refresh the district in the request desk.",
          );
      })
      .catch((err) => {
        // Access-only roles can still download their authorized observations.
        if (live && !(err instanceof Error && err.message === "403"))
          setError("Fleet proposals unavailable.");
      })
      .finally(() => {
        if (live) setFleetReady(true);
      });
    return () => {
      live = false;
    };
  }, [token, district.version, attempt]);
  return (
    <section className="info">
      <h1>Access and fleet analysis</h1>
      <button
        disabled={
          !access ||
          !fleetReady ||
          !!error ||
          loadingReplay ||
          !!replayError ||
          (fleet !== undefined &&
            history?.version !== (replay?.version ?? district.version))
        }
        onClick={() => {
          const url = URL.createObjectURL(
            new Blob(
              [
                JSON.stringify(
                  {
                    simulated: true,
                    current: {
                      revision: district.version,
                      clock: district.clock,
                      access,
                      fleet,
                    },
                    history,
                    replay: replay && {
                      revision: replay.version,
                      clock: replay.clock,
                      inventory: replay.inventory,
                    },
                  },
                  null,
                  2,
                ),
              ],
              { type: "application/json" },
            ),
          );
          const link = document.createElement("a");
          link.href = url;
          link.download = "floodway-exercise-report.json";
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}
      >
        Export exercise report
      </button>
      {error && (
        <div role="alert">
          {error}{" "}
          <button
            onClick={() => {
              setFleetReady(false);
              setError("");
              setAccess(undefined);
              setFleet(undefined);
              retry((n) => n + 1);
            }}
          >
            Retry analysis
          </button>
        </div>
      )}
      <h2>Current road observations</h2>
      {!access ? (
        <p>{error ? "Observations unavailable." : "Loading observations…"}</p>
      ) : access.layer ? (
        <>
          <p>
            {access.layer.source} · Observed {access.layer.captured_at} ·{" "}
            {observationAge(access.layer.captured_at, district.clock)} ·
            Available {access.layer.available_at}
          </p>
          <ul>
            {access.layer.signals.map((signal) => (
              <li key={signal.edge}>
                {signal.edge} · {signal.reason}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>Radar layer unavailable at this exercise time.</p>
      )}
      <h2>Current directed access</h2>
      <ul>
        {Object.entries(access?.access ?? {}).map(([key, value]) => (
          <li key={key}>
            {key.replaceAll("_", " ")} · {value.people} people
          </li>
        ))}
      </ul>
      <h2>Current inspection queue</h2>
      <ul>
        {access?.inspections.map((item) => (
          <li key={item.edge}>
            {item.edge} · {item.reason} · Potential access for {item.people}{" "}
            people
          </li>
        ))}
      </ul>
      {fleet && (
        <>
          <h2>Current fleet proposals</h2>
          <p>
            {fleet.status} · {district.inventory.water_kits} kits in stock
          </p>
          <ul>
            {fleet.assignments.map((item) => (
              <li key={item.request_id}>
                {item.request_id} · {item.truck_id} · {item.minutes} min
              </li>
            ))}
          </ul>
          <ul>
            {Object.entries(fleet.unallocated).map(([id, item]) => (
              <li key={id}>
                {id} · {item.kits} kits outstanding · {item.reason}
              </li>
            ))}
          </ul>
          <h2>Replay</h2>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const version = Number(
                new FormData(event.currentTarget).get("revision"),
              );
              const request = ++replayRequest.current;
              setLoadingReplay(true);
              setReplayError("");
              try {
                const result = await api<District>(
                  token,
                  "replay?version=" + version,
                );
                if (request === replayRequest.current) {
                  if (result.version !== version || result.simulated !== true)
                    throw Error();
                  setReplay(result);
                }
              } catch {
                if (request === replayRequest.current)
                  setReplayError("Replay unavailable for this revision.");
              } finally {
                if (request === replayRequest.current) setLoadingReplay(false);
              }
            }}
          >
            <label>
              Revision{" "}
              <input
                name="revision"
                type="number"
                required
                min={1}
                max={district.version}
                defaultValue={1}
              />
            </label>
            <button>View revision</button>
            {(replay || loadingReplay || replayError) && (
              <button
                type="button"
                onClick={() => {
                  replayRequest.current++;
                  setReplay(undefined);
                  setReplayError("");
                  setLoadingReplay(false);
                }}
              >
                Return to current revision
              </button>
            )}
          </form>
          {loadingReplay && <p role="status">Loading revision…</p>}
          {replayError && <p role="alert">{replayError}</p>}
          <AccessHistory
            key={replay?.version ?? district.version}
            token={token}
            version={replay?.version ?? district.version}
            onHistory={setHistory}
          />
          {replay && (
            <p>
              Simulated revision {replay.version} · {replay.clock} ·{" "}
              {replay.inventory.water_kits} kits ·{" "}
              {
                Object.values(replay.deliveries).filter(
                  (item) => item.state === "received",
                ).length
              }{" "}
              completed deliveries
            </p>
          )}
        </>
      )}
    </section>
  );
}
