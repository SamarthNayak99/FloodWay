import {
  useCallback,
  useState,
  useEffect,
  lazy,
  Suspense,
  type FormEvent,
} from "react";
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
  update,
}: {
  district: District;
  token: string;
  update: (district: District) => void;
}) {
  const [selected, select] = useState(district.locations[0]?.id);
  const [search, setSearch] = useState("");
  const locate = useCallback((id: string) => {
    setSearch("");
    select(id);
  }, []);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState("");
  const place =
    district.locations.find((p) => p.id === selected) ?? district.locations[0];
  const matches = district.locations
    .map((location, index) => ({ location, index }))
    .filter(({ location }) =>
      [location.name, location.kind, location.id].some((value) =>
        value.toLowerCase().includes(search.trim().toLowerCase()),
      ),
    );
  const requests = district.requests.filter(
    (request) => request.destination === place?.id,
  );
  const trucks = district.vehicles.filter(
    (vehicle) => vehicle.location === place?.id,
  );
  async function refresh() {
    setRefreshing(true);
    setNotice("");
    try {
      const next = await getDistrict(token);
      if (next.version < district.version) {
        setNotice(
          "The server returned an older revision. Showing the current snapshot.",
        );
        return;
      }
      update(next);
      setNotice(
        next.version === district.version
          ? "Already up to date."
          : "Loaded revision " + next.version + ".",
      );
    } catch {
      setNotice("Refresh failed. Showing the last loaded snapshot.");
    } finally {
      setRefreshing(false);
    }
  }
  return (
    <>
      <div className="title">
        <div>
          <small>Kerala &nbsp; / &nbsp; Kuttanad</small>
          <h1>District overview</h1>
        </div>
        <div className="snapshot">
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
          <button disabled={refreshing} onClick={refresh}>
            {refreshing ? "Refreshing…" : "Refresh overview"}
          </button>
        </div>
      </div>
      {notice && <p role="status">{notice}</p>}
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
                selected={place.id}
                select={locate}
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
            <div className="directory-search">
              <input
                type="search"
                aria-label="Search locations"
                placeholder="Search by place, type or ID"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className="place-summary" aria-live="polite">
                <strong>{place.name}</strong>
                <div>
                  {requests.length} requests ·{" "}
                  {requests.reduce((total, item) => total + item.kits, 0)} kits
                  requested
                </div>
                <div>
                  {trucks.length
                    ? trucks.map((truck) => truck.id).join(", ")
                    : "No trucks at this location"}
                </div>
              </div>
              {!matches.length && <p>No matching locations.</p>}
            </div>
            <table aria-label="District locations">
              <thead>
                <tr>
                  <th scope="col">Location</th>
                  <th scope="col">Type</th>
                </tr>
              </thead>
              <tbody>
                {matches.map(({ location: p, index: i }) => (
                  <tr
                    key={p.id}
                    className={place.id === p.id ? "selected" : ""}
                  >
                    <th scope="row">
                      <button
                        onClick={() => select(p.id)}
                        aria-pressed={place.id === p.id}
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

type View = "atlas" | "overview" | "desk" | "analysis";
function currentView(): View | undefined {
  const value = window.location.hash.slice(1);
  if (
    value === "atlas" ||
    value === "overview" ||
    value === "desk" ||
    value === "analysis"
  )
    return value;
}
function App() {
  const [view, setView] = useState(currentView);
  useEffect(() => {
    const sync = () => setView(currentView());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  function navigate(next: View) {
    if (next === activeView) return;
    if (!currentView()) history.replaceState(null, "", "#" + activeView);
    window.location.hash = next;
  }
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
  const hasAtlas = Boolean(atlas || regions.length);
  const activeView =
    view === "atlas" && !hasAtlas
      ? "overview"
      : (view ?? (hasAtlas ? "atlas" : "overview"));
  function update(district: District) {
    setSession((previous) =>
      previous &&
      previous.token === session?.token &&
      district.version >= previous.district.version
        ? { ...previous, district }
        : previous,
    );
  }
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
              stroke="#155eef"
              strokeWidth="3"
              strokeLinecap="round"
            >
              <path d="M3 11 Q10 5 16 11 T29 11 M3 18 Q10 12 16 18 T29 18 M3 25 Q10 19 16 25 T29 25" />
            </svg>
            FloodWay
          </strong>
          {session && (
            <>
              <nav aria-label="Console views">
                {(atlas || regions.length > 0) && (
                  <button
                    aria-pressed={activeView === "atlas"}
                    onClick={() => navigate("atlas")}
                  >
                    Satellite atlas
                  </button>
                )}
                <button
                  aria-pressed={activeView === "overview"}
                  onClick={() => navigate("overview")}
                >
                  Overview
                </button>
                <button
                  aria-pressed={activeView === "desk"}
                  onClick={() => navigate("desk")}
                >
                  Request desk
                </button>
                <button
                  aria-pressed={activeView === "analysis"}
                  onClick={() => navigate("analysis")}
                >
                  Analysis
                </button>
              </nav>
              <button
                className="logout"
                onClick={() => {
                  history.replaceState(
                    null,
                    "",
                    location.pathname + location.search,
                  );
                  setView(undefined);
                  setSession(undefined);
                }}
              >
                Sign out
              </button>
            </>
          )}
        </div>
      </header>
      {session && !atlasActive && (
        <aside>Simulated data · Training exercise only</aside>
      )}
      <main className={atlasActive ? "atlas-app-main" : undefined}>
        {session ? (
          <>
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
              <Desk {...session} update={update} />
            ) : (
              <DistrictView
                update={update}
                token={session.token}
                district={session.district}
              />
            )}
          </>
        ) : (
          <div className="welcome">
            <div className="welcome-copy">
              <h1>
                Flood relief
                <br />
                operations
              </h1>
              <p>
                Explore satellite imagery, check road access and coordinate
                relief deliveries.
              </p>
            </div>
            <section className="login">
              <h2>Open your workspace</h2>
              <p>
                Use your assigned token to enter the private training exercise.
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
          </div>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
