import { useEffect, useRef, useState, type FormEvent } from "react";

export type Coordinate = [number, number];
export type Route = {
  coordinates: Coordinate[];
  distance_m: number;
  flood_m: number;
  prior_m: number;
  unknown_m: number;
};
type RouteResult = {
  region?: string;
  dataset_version?: string;
  origin: Coordinate;
  destination: Coordinate;
  origin_offset_m: number;
  destination_offset_m: number;
  shortest: Route;
  screened: Route | null;
};
type Endpoint = "start" | "end";
const formatPoint = ([lon, lat]: Coordinate) =>
  [lon.toFixed(6), lat.toFixed(6)].join(", ");
const length = (m: number) =>
  m > 0 && m < 1
    ? "<1 m"
    : m >= 1000
      ? (m / 1000).toFixed(2) + " km"
      : Math.round(m) + " m";
const parsePoint = (text: string): Coordinate => {
  const values = text.split(",").map((value) => value.trim());
  if (
    values.length !== 2 ||
    values.some((value) => !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value))
  ) {
    throw new Error("Enter longitude and latitude separated by a comma.");
  }
  return [Number(values[0]), Number(values[1])];
};

export default function AtlasRouter({
  bounds,
  token,
  region,
  radar,
  datasetVersion,
  from,
  to,
  picking,
  setPicking,
  picked,
  onRoute,
}: {
  bounds: [number, number, number, number];
  token: string;
  region?: string;
  radar: boolean;
  datasetVersion?: string;
  from?: Coordinate;
  to?: Coordinate;
  picking: Endpoint | null;
  setPicking: (endpoint: Endpoint | null) => void;
  picked?: { endpoint: Endpoint; point: Coordinate };
  onRoute: (route: Route | null) => void;
}) {
  const [start, setStart] = useState(from ? formatPoint(from) : "");
  const [end, setEnd] = useState(to ? formatPoint(to) : "");
  const [result, setResult] = useState<RouteResult>();
  const [choice, setChoice] = useState<"shortest" | "screened">("shortest");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController>(null);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!picked) return;
    (picked.endpoint === "start" ? setStart : setEnd)(
      formatPoint(picked.point),
    );
    request.current?.abort();
    setBusy(false);
    setError("");
    setResult(undefined);
    onRoute(null);
  }, [picked, onRoute]);

  function change(endpoint: Endpoint, value: string) {
    (endpoint === "start" ? setStart : setEnd)(value);
    request.current?.abort();
    setBusy(false);
    setError("");
    setResult(undefined);
    onRoute(null);
  }

  function reverse() {
    setPicking(null);
    change("start", end);
    setEnd(start);
  }

  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPicking(null);
    setResult(undefined);
    setError("");
    setBusy(true);
    onRoute(null);
    try {
      const [startLon, startLat] = parsePoint(start);
      const [endLon, endLat] = parsePoint(end);
      const [west, south, east, north] = bounds;
      for (const [lon, lat] of [
        [startLon, startLat],
        [endLon, endLat],
      ]) {
        if (lon < west || lon > east || lat < south || lat > north)
          throw new Error("Choose both points inside the selected study area.");
      }
      const query = new URLSearchParams({
        start_lon: String(startLon),
        start_lat: String(startLat),
        end_lon: String(endLon),
        end_lat: String(endLat),
      });
      if (region) query.set("region", region);
      const response = await fetch("/atlas-route?" + query, {
        signal: controller.signal,
        headers: { Authorization: "Bearer " + token },
        cache: "no-store",
      });
      if (!response.ok) {
        const { message } = await response.json().catch(() => ({}));
        throw new Error(
          response.status === 422 && typeof message === "string"
            ? message
            : "Routing is unavailable.",
        );
      }
      const data: RouteResult = await response.json();
      if (controller.signal.aborted) return;
      if (
        datasetVersion &&
        (data.dataset_version !== datasetVersion || data.region !== region)
      )
        throw new Error(
          "Map data changed. Reload this study area before routing.",
        );
      setResult(data);
      setChoice("shortest");
      onRoute(data.shortest);
    } catch (err) {
      if (!controller.signal.aborted)
        setError(
          err instanceof Error ? err.message : "Routing is unavailable.",
        );
    } finally {
      if (request.current === controller) setBusy(false);
    }
  }

  const route = result?.[choice];

  function downloadRoute() {
    if (!route || !result) return;
    const documentRoute = {
      type: "Feature",
      geometry: { type: "LineString", coordinates: route.coordinates },
      properties: {
        region: result.region ?? "kuttanad",
        dataset_version: result.dataset_version ?? null,
        option: choice,
        verified: false,
        distance_m: route.distance_m,
        potential_new_water_m: radar ? route.flood_m : null,
        prior_water_m: radar ? route.prior_m : null,
        unknown_radar_m: route.unknown_m,
        origin_offset_m: result.origin_offset_m,
        destination_offset_m: result.destination_offset_m,
        attribution:
          "© OpenStreetMap contributors. See https://www.openstreetmap.org/copyright",
      },
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(documentRoute, null, 2)], {
        type: "application/geo+json",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `floodway-${result.region ?? "kuttanad"}-route.geojson`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="atlas-panel-group atlas-routing">
      <div className="atlas-route-field">
        <h2>Plan a route</h2>
        <button type="button" onClick={reverse}>
          Swap points
        </button>
      </div>
      <form onSubmit={calculate}>
        {(["start", "end"] as const).map((endpoint) => (
          <div className="atlas-route-field" key={endpoint}>
            <label htmlFor={`atlas-${endpoint}`}>
              {endpoint === "start" ? "Start" : "Destination"}
            </label>
            <button
              type="button"
              aria-pressed={picking === endpoint}
              onClick={() => setPicking(picking === endpoint ? null : endpoint)}
            >
              Pick {endpoint}
            </button>
            <input
              id={`atlas-${endpoint}`}
              value={endpoint === "start" ? start : end}
              onChange={(event) => change(endpoint, event.target.value)}
              required
              placeholder="Longitude, latitude"
            />
          </div>
        ))}
        {picking && (
          <p role="status">
            Click the map to set the{" "}
            {picking === "start" ? "start" : "destination"}.
          </p>
        )}
        <button className="atlas-calculate" disabled={busy}>
          {busy ? "Calculating…" : "Calculate routes"}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {result && route && (
        <div className="atlas-route-results" aria-live="polite">
          <div className="atlas-result-summary">
            <span>Road distance</span>
            <strong>{length(route.distance_m)}</strong>
            <span>Passability unverified</span>
          </div>
          <div className="atlas-route-choices" aria-label="Route options">
            <button
              aria-pressed={choice === "shortest"}
              onClick={() => {
                setChoice("shortest");
                onRoute(result.shortest);
              }}
            >
              Shortest · {length(result.shortest.distance_m)}
            </button>
            {result.screened &&
              (result.screened.distance_m !== result.shortest.distance_m ||
                JSON.stringify(result.screened.coordinates) !==
                  JSON.stringify(result.shortest.coordinates)) && (
                <button
                  aria-pressed={choice === "screened"}
                  onClick={() => {
                    setChoice("screened");
                    onRoute(result.screened);
                  }}
                >
                  Radar-screened · {length(result.screened.distance_m)}
                </button>
              )}
          </div>
          <dl>
            <div>
              <dt>Potential new water</dt>
              <dd>{radar ? length(route.flood_m) : "Unavailable"}</dd>
            </div>
            <div>
              <dt>Prior water</dt>
              <dd>{radar ? length(route.prior_m) : "Unavailable"}</dd>
            </div>
            <div>
              <dt>Unknown radar coverage</dt>
              <dd>{length(route.unknown_m)}</dd>
            </div>
          </dl>
          <p>
            Points snapped to mapped road nodes. Offsets{" "}
            {result.origin_offset_m} m at start, {result.destination_offset_m} m
            at destination. Offsets are excluded from driving distance.
          </p>
          {radar && !result.screened && (
            <p>
              No path avoiding sampled water and unknown coverage was found
              between those road nodes.
            </p>
          )}
          <p>
            {radar
              ? "Historical radar screening only."
              : "No paired radar observations."}{" "}
            Passability is unverified.
          </p>
          <button
            type="button"
            className="atlas-export"
            onClick={downloadRoute}
          >
            Download GeoJSON
          </button>
        </div>
      )}
    </div>
  );
}
