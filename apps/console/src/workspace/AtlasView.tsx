import { useEffect, useState } from "react";
import Atlas, { type AtlasManifest, type AtlasRegion } from "../Atlas";
import Comparison from "../features/atlas/Atlas";
export default function AtlasView({ token }: { token: string }) {
  const [regions, setRegions] = useState<AtlasRegion[]>([]);
  const [region, select] = useState(""),
    [attempt, retry] = useState(0);
  const [issue, warn] = useState(""),
    [manifest, load] = useState<AtlasManifest & { fixture?: boolean }>();
  useEffect(() => {
    const c = new AbortController();
    const signal = AbortSignal.any([c.signal, AbortSignal.timeout(12000)]);
    const get = (url: string) =>
      fetch(url, { signal, redirect: "error", cache: "no-store" });
    async function open() {
      let id = region;
      if (!id) {
        const catalog = await get("/atlas-catalog");
        if (catalog.status >= 500) throw Error();
        const options: AtlasRegion[] =
          catalog.ok &&
          catalog.headers.get("content-type")?.includes("application/json")
            ? ((await catalog.json()).regions ?? [])
            : [];
        if (c.signal.aborted) return;
        setRegions(options);
        select(options[0]?.id ?? "legacy");
        return;
      }
      const res = await get(
        "/atlas-data/" +
          (id === "legacy" ? "" : encodeURIComponent(id) + "/") +
          "manifest.json",
      );
      if (c.signal.aborted) return;
      if (
        (res.status === 404 ||
          res.headers.get("content-type")?.includes("text/html")) &&
        id === "legacy"
      ) {
        warn(
          "No local atlas installed. The exercise is available in Operations.",
        );
        return;
      }
      if (!res.ok) throw Error();
      const next = await res.json();
      if (
        next.bounds?.length !== 4 ||
        !next.bounds.every(Number.isFinite) ||
        (id !== "legacy" && next.id !== id)
      )
        throw Error();
      if (!c.signal.aborted) load(next);
    }
    open().catch(() => {
      if (!c.signal.aborted)
        warn("This study area could not load. Check its local data pack.");
    });
    return () => c.abort();
  }, [region, attempt]);
  function change(id: string) {
    load(undefined);
    warn("");
    select(id);
  }
  if (!manifest)
    return (
      <div className="reports">
        <article className="sheet">
          <p className="eyebrow">Historical maps</p>
          <h2>Regional atlas</h2>
          <p role={issue ? "alert" : "status"}>
            {issue || "Loading study area…"}
          </p>
          {issue && (
            <div className="row wrap">
              {regions.length > 0 && (
                <label>
                  Study area
                  <select
                    value={region}
                    onChange={(e) => change(e.target.value)}
                  >
                    {regions.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}, {r.state}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button
                className="secondary"
                onClick={() => {
                  warn("");
                  if (region === "legacy") select("");
                  retry((n) => n + 1);
                }}
              >
                Retry map
              </button>
            </div>
          )}
        </article>
      </div>
    );
  if (manifest.fixture) return <Comparison />;
  return (
    <div className="regional atlas-app-main">
      <p className="historical">
        Historical study · Modern roads are unverified · For analysis only
      </p>
      <Atlas
        key={region}
        {...{ token, regions, region, manifest, onRegion: change }}
      />
    </div>
  );
}
