import { useState, useEffect, lazy, Suspense, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { getDistrict, type District } from "./district";
import "./styles.css";
import Desk from "./Desk";
import AnalysisView from "./AnalysisView";

import type { AtlasManifest, AtlasRegion } from "./Atlas";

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
  const [selection, setSelection] = useState<{
    region: string;
    manifest: AtlasManifest;
  }>();
  const [regions, setRegions] = useState<AtlasRegion[]>([]);
  const [region, setRegion] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [atlasIssue, setAtlasIssue] = useState("");
  const [session, setSession] = useState<{
    district: District;
    token: string;
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/atlas-catalog", { signal: controller.signal })
      .then(async (response) => {
        if (
          response.ok &&
          response.headers.get("content-type")?.includes("application/json")
        ) {
          const data: { regions?: AtlasRegion[] } = await response.json();
          if (!controller.signal.aborted && data.regions?.length) {
            setRegions(data.regions);
            setRegion(data.regions[0].id);
            return;
          }
        }
        if (!controller.signal.aborted) setRegion("legacy");
      })
      .catch(() => {
        if (!controller.signal.aborted) setRegion("legacy");
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!region) return;
    const controller = new AbortController();
    setAtlasIssue("");

    const url =
      "/atlas-data/" +
      (region === "legacy" ? "" : encodeURIComponent(region) + "/") +
      "manifest.json";
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (
          !response.ok ||
          !response.headers.get("content-type")?.includes("application/json")
        )
          throw new Error("Atlas data is unavailable for this area.");
        const data = (await response.json()) as AtlasManifest;
        if (data.bounds?.length !== 4) throw new Error("Invalid map extent.");
        if (!controller.signal.aborted)
          setSelection({ region, manifest: data });
      })
      .catch(() => {
        if (!controller.signal.aborted && region !== "legacy")
          setAtlasIssue("This regional data pack could not load.");
      });
    return () => controller.abort();
  }, [region, loadAttempt]);
  const atlas = selection?.region === region ? selection.manifest : undefined;
  const activeView = view ?? (atlas || regions.length ? "atlas" : "overview");
  const atlasActive = Boolean(session && activeView === "atlas");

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
              {(atlas || regions.length > 0) && (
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
            {activeView === "atlas" ? (
              atlas ? (
                <Suspense fallback={<p>Preparing satellite atlas…</p>}>
                  <Atlas
                    key={region}
                    manifest={atlas}
                    token={session.token}
                    regions={regions}
                    region={region}
                    onRegion={setRegion}
                  />
                </Suspense>
              ) : (
                <div className="atlas-load">
                  <p role={atlasIssue ? "alert" : "status"}>
                    {atlasIssue || "Loading study area…"}
                  </p>
                  {atlasIssue && (
                    <button onClick={() => setLoadAttempt((n) => n + 1)}>
                      Retry map
                    </button>
                  )}
                  {atlasIssue && (
                    <label>
                      Study area{" "}
                      <select
                        value={region}
                        onChange={(event) => setRegion(event.target.value)}
                      >
                        {regions.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}, {item.state}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )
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
