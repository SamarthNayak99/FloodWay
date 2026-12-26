import { useState, useEffect, lazy, Suspense, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { getDistrict, type District } from "./district";
import "./styles.css";
import Desk from "./Desk";
import AnalysisView from "./AnalysisView";

import type { AtlasManifest } from "./Atlas";

const Atlas = lazy(() => import("./Atlas"));
const StudyMap = lazy(() => import("./StudyMap"));

function DistrictView({
  district,
  token,
}: {
  district: District;
  token: string;
}) {
  const [selected, select] = useState(district.locations[0]?.id);
  const place = district.locations.find((p) => p.id === selected);
  return (
    <>
      <div className="title">
        <div>
          <small>Kerala &nbsp; / &nbsp; Kuttanad</small>
          <h1>District overview</h1>
        </div>
        <time dateTime={district.clock}>
          {new Date(district.clock).toLocaleString("en-GB", {
            timeZone: "UTC",
            day: "numeric",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })}{" "}
          UTC
        </time>
      </div>
      <dl>
        {[
          [district.locations.length, "Locations"],
          [district.vehicles.length, "Trucks"],
          [district.inventory.water_kits ?? "Restricted", "Water kits"],
          [district.requests.length, "Requests"],
        ].map(([value, title]) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {place ? (
        <div className="workspace">
          <section className="map">
            <h2>
              District map <small>Offline · schematic</small>
            </h2>
            <Suspense fallback={<p>Preparing map…</p>}>
              <StudyMap
                token={token}
                district={district}
                selected={selected}
                select={select}
              />
            </Suspense>
            <div className="current" aria-live="polite">
              <strong>{place.name}</strong> · {place.kind}
              <br />
              {place.lat.toFixed(4)}° N &nbsp; {place.lon.toFixed(4)}° E
            </div>
          </section>
          <section>
            <h2>Location directory</h2>
            <table aria-label="District locations">
              <thead>
                <tr>
                  <th scope="col">Location</th>
                  <th scope="col">Type</th>
                </tr>
              </thead>
              <tbody>
                {district.locations.map((p, i) => (
                  <tr
                    key={p.id}
                    className={selected === p.id ? "selected" : ""}
                  >
                    <th scope="row">
                      <button
                        onClick={() => select(p.id)}
                        aria-pressed={selected === p.id}
                      >
                        <span>{i + 1}</span>
                        {p.name}
                      </button>
                    </th>
                    <td>{p.kind}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      ) : (
        <p role="status">No locations in this district.</p>
      )}
    </>
  );
}

function App() {
  const [view, setView] = useState<
    "atlas" | "overview" | "desk" | "analysis"
  >();
  const [atlas, setAtlas] = useState<AtlasManifest>();
  const [session, setSession] = useState<{
    district: District;
    token: string;
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/atlas-data/manifest.json", { signal: controller.signal })
      .then((response) => {
        if (
          !response.ok ||
          !response.headers.get("content-type")?.includes("application/json")
        )
          return;
        return response.json() as Promise<AtlasManifest>;
      })
      .then((data) => {
        if (!controller.signal.aborted && data?.bounds?.length === 4)
          setAtlas(data);
      })
      .catch(() => {
        /* The simulation also works without a geographic data pack. */
      });
    return () => controller.abort();
  }, []);
  const activeView = view ?? (atlas ? "atlas" : "overview");
  const atlasActive = Boolean(session && atlas && activeView === "atlas");

  async function connect(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const token = String(new FormData(e.currentTarget).get("token")).trim();
    setError("");
    setBusy(true);
    try {
      setSession({ token, district: await getDistrict(token) });
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      setError(
        code === "401" || code === "403"
          ? "Access denied. Check the access token."
          : code === "404"
            ? "The district has not been seeded."
            : "Unable to load the district. Retry when the service is available.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className={atlasActive ? "atlas-app-header" : undefined}>
        <div className="bar">
          <strong>
            <svg
              aria-hidden="true"
              width="32"
              height="32"
              viewBox="0 0 32 32"
              fill="none"
              stroke="#6be3ca"
              strokeWidth="3"
              strokeLinecap="round"
            >
              <path d="M3 11 Q10 5 16 11 T29 11 M3 18 Q10 12 16 18 T29 18 M3 25 Q10 19 16 25 T29 25" />
            </svg>
            FloodWay
          </strong>
          {session && (
            <button
              onClick={() => {
                setView(undefined);
                setSession(undefined);
              }}
            >
              Sign out
            </button>
          )}
        </div>
      </header>
      {!atlasActive && <aside>Simulated data · Training exercise only</aside>}
      <main className={atlasActive ? "atlas-app-main" : undefined}>
        {session ? (
          <>
            <nav aria-label="Console views">
              {atlas && (
                <button
                  aria-pressed={activeView === "atlas"}
                  onClick={() => setView("atlas")}
                >
                  Satellite atlas
                </button>
              )}
              <button
                aria-pressed={activeView === "overview"}
                onClick={() => setView("overview")}
              >
                Overview
              </button>
              <button
                aria-pressed={activeView === "desk"}
                onClick={() => setView("desk")}
              >
                Request desk
              </button>
              <button
                aria-pressed={activeView === "analysis"}
                onClick={() => setView("analysis")}
              >
                Analysis
              </button>
            </nav>
            {activeView === "atlas" && atlas ? (
              <Suspense fallback={<p>Preparing satellite atlas…</p>}>
                <Atlas manifest={atlas} token={session.token} />
              </Suspense>
            ) : activeView === "analysis" ? (
              <AnalysisView key={session.district.version} {...session} />
            ) : activeView === "desk" ? (
              <Desk
                {...session}
                update={(district) =>
                  setSession((previous) =>
                    previous &&
                    previous.token === session.token &&
                    district.version >= previous.district.version
                      ? { ...previous, district }
                      : previous,
                  )
                }
              />
            ) : (
              <DistrictView token={session.token} district={session.district} />
            )}
          </>
        ) : (
          <section className="login">
            <small>Kuttanad · Kerala</small>
            <h1>District operations</h1>
            <p>
              Connect to the private relief exercise to view the district map
              and delivery requests.
            </p>
            <form onSubmit={connect}>
              <label htmlFor="token">Access token</label>
              <input
                id="token"
                name="token"
                type="password"
                required
                autoComplete="off"
              />
              {error && <p role="alert">{error}</p>}
              <button disabled={busy}>
                {busy ? "Connecting…" : "Open console"}
              </button>
            </form>
          </section>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
