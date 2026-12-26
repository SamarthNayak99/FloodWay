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
  m >= 1000 ? (m / 1000).toFixed(2) + " km" : m + " m";
const parsePoint = (text: string): Coordinate => {
  const values = text.split(",").map((value) => value.trim());
  if (
    values.length !== 2 ||
    values.some((value) => !value || !Number.isFinite(Number(value)))
  ) {
    throw new Error("Enter longitude and latitude separated by a comma.");
  }
  return [Number(values[0]), Number(values[1])];
};

export default function AtlasRouter({
  token,
  from,
  to,
  picking,
  setPicking,
  picked,
  onRoute,
}: {
  token: string;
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
      const query = new URLSearchParams({
        start_lon: String(startLon),
        start_lat: String(startLat),
        end_lon: String(endLon),
        end_lat: String(endLat),
      });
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
  return (
    <div className="atlas-panel-group atlas-routing">
      <h2>Plan a route</h2>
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
            {result.screened && (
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
              <dd>{length(route.flood_m)}</dd>
            </div>
            <div>
              <dt>Prior water</dt>
              <dd>{length(route.prior_m)}</dd>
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
          {!result.screened && (
            <p>
              No path avoiding sampled water and unknown coverage was found
              between those road nodes.
            </p>
          )}
          <p>Historical radar screening only. Passability is unverified.</p>
        </div>
      )}
    </div>
  );
}
