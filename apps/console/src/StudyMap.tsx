import { observationAge } from "./observationAge";
import { useEffect, useRef, useState } from "react";
import {
  Map as LibreMap,
  Marker,
  NavigationControl,
  LngLatBounds,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { api, type District } from "./district";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

setWorkerUrl(workerUrl);

type Overlay = {
  version: number;
  paths: Record<string, number[][]>;
  layer: null | {
    source: string;
    captured_at: string;
    available_at: string;
    cells: {
      geometry: { type: "Polygon"; coordinates: number[][][] };
      class: number;
    }[];
    signals: { edge: string; reason: string }[];
  };
};
const roads = {
  verified: "#116255",
  review: "#ae5700",
  closed: "#b51f42",
  unknown: "#566477",
};
const water = {
  "Candidate water": "#45b6ec",
  "Prior water": "#1762ac",
  "Missing coverage": "#917c9f",
};

type Props = {
  token: string;
  district: District;
  selected: string;
  select: (id: string) => void;
};

export default function StudyMap({ district, selected, select, token }: Props) {
  const [overlay, setOverlay] = useState<Overlay | null>();
  useEffect(() => {
    let live = true;
    api<Overlay>(token, "access")
      .then((result) => {
        if (live)
          setOverlay(result.version === district.version ? result : null);
      })
      .catch(() => {
        if (live) setOverlay(null);
      });
    return () => {
      live = false;
    };
  }, [token, district.version]);
  const current = overlay?.version === district.version ? overlay : null;
  const layer =
    current?.layer &&
    Date.parse(current.layer.available_at) <= Date.parse(district.clock)
      ? current.layer
      : null;
  const clock = Date.parse(district.clock);
  const warnings = (district.evidence ?? [])
    .filter(
      (entry) =>
        entry.warning &&
        Date.parse(entry.captured_at) <= clock &&
        Date.parse(entry.ingested_at) <= clock,
    )
    .reverse();
  const status = (id: string, boundary: boolean) => {
    const value = district.statuses?.[id];
    return value === "closed"
      ? "closed"
      : boundary
        ? "unknown"
        : value === "verified" || value === "review"
          ? value
          : "unknown";
  };
  const host = useRef<HTMLDivElement>(null);
  const markers = useRef(new Map<string, Marker>());
  const focusRoad = useRef<(id: string) => void>(() => {});
  const [ready, setReady] = useState(false);
  const [road, setRoad] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (overlay === undefined) return;
    const locations = new Map(
      district.locations.map((p) => [p.id, [p.lon, p.lat] as [number, number]]),
    );
    const bounds = new LngLatBounds();
    locations.forEach((point) => bounds.extend(point));
    for (const cell of layer?.cells ?? [])
      for (const ring of cell.geometry.coordinates)
        for (const [lon, lat] of ring) bounds.extend([lon, lat]);
    const paths = new Map<string, number[][]>();
    let map: LibreMap;
    try {
      map = new LibreMap({
        container: host.current!,
        bounds,
        fitBoundsOptions: { padding: 45, maxZoom: 14 },
        attributionControl: false,
        renderWorldCopies: false,
        dragRotate: false,
        style: {
          version: 8,
          sources: {
            radar: {
              type: "geojson",
              data: {
                type: "FeatureCollection",
                features: (layer?.cells ?? []).map((cell) => ({
                  type: "Feature",
                  geometry: cell.geometry,
                  properties: { kind: cell.class },
                })),
              },
            },
            roads: {
              type: "geojson",
              data: {
                type: "FeatureCollection",
                features: district.edges.map((edge) => {
                  const start = locations.get(edge.source)!,
                    end = locations.get(edge.target)!;
                  // Separate overlapping branches in the fictional network.
                  const via =
                    edge.id === "detour"
                      ? [
                          [76.41, 9.4],
                          [76.445, 9.4],
                        ]
                      : edge.id === "service"
                        ? [[76.385, 9.45]]
                        : [];
                  const coordinates = current?.paths?.[edge.id] ?? [
                    start,
                    ...via,
                    end,
                  ];
                  paths.set(edge.id, coordinates);
                  return {
                    type: "Feature",
                    geometry: { type: "LineString", coordinates },
                    properties: {
                      id: edge.id,
                      status: status(edge.id, edge.boundary),
                    },
                  };
                }),
              },
            },
          },
          layers: [
            {
              id: "ground",
              type: "background",
              paint: { "background-color": "#e1ece7" },
            },
            {
              id: "observations",
              type: "fill",
              source: "radar",
              paint: {
                "fill-color": [
                  "match",
                  ["get", "kind"],
                  1,
                  water["Candidate water"],
                  2,
                  water["Prior water"],
                  water["Missing coverage"],
                ],
                "fill-opacity": 0.68,
              },
            },
            {
              id: "focus",
              type: "line",
              source: "roads",
              filter: ["==", ["get", "id"], ""],
              paint: {
                "line-color": "#6862e9",
                "line-width": 14,
                "line-opacity": 0.65,
              },
            },
            {
              id: "casing",
              type: "line",
              source: "roads",
              paint: { "line-color": "#fff", "line-width": 8 },
            },
            {
              id: "links",
              type: "line",
              source: "roads",
              paint: {
                "line-color": [
                  "match",
                  ["get", "status"],
                  "verified",
                  roads.verified,
                  "closed",
                  roads.closed,
                  "review",
                  roads.review,
                  roads.unknown,
                ],
                "line-width": 4,
              },
            },
          ],
        },
      });
    } catch {
      setFailed(true);
      return;
    }
    focusRoad.current = (id) => {
      const coordinates = paths.get(id);
      const extent = new LngLatBounds();
      if (coordinates)
        for (const [lon, lat] of coordinates) extent.extend([lon, lat]);
      map.setFilter("focus", ["==", ["get", "id"], id]);
      map.fitBounds(coordinates ? extent : bounds, {
        padding: 45,
        maxZoom: 14,
        duration: 0,
      });
    };
    map.once("load", () => {
      map.getContainer().dataset.ready = "true";
      setReady(true);
    });
    map.addControl(new NavigationControl({ showCompass: false }));
    const pins = markers.current;
    district.locations.forEach((p, i) => {
      const trucks = district.vehicles.filter((v) => v.location === p.id);
      if (trucks.length) {
        const badge = document.createElement("button");
        badge.type = "button";
        const names = trucks.map((v) => v.id).join(", ");
        badge.textContent =
          trucks.length === 1 ? names : trucks.length + " trucks";
        badge.title = names + " at " + p.name;
        badge.setAttribute("aria-label", badge.title);
        badge.onclick = () => select(p.id);
        Object.assign(badge.style, {
          fontSize: "12px",
          padding: "3px 7px",
          background: "#553c86",
          border: "1px solid white",
          color: "white",
          whiteSpace: "nowrap",
        });
        new Marker({ element: badge, anchor: "bottom", offset: [0, -18] })
          .setLngLat(locations.get(p.id)!)
          .addTo(map);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "pin";
      button.textContent = String(i + 1);
      button.title = p.name;
      button.setAttribute("aria-label", "Locate " + p.name);
      button.onclick = () => select(p.id);
      pins.set(
        p.id,
        new Marker({ element: button })
          .setLngLat(locations.get(p.id)!)
          .addTo(map),
      );
    });
    return () => {
      focusRoad.current = () => {};
      setReady(false);
      pins.clear();
      map.remove();
    };
  }, [district, select, overlay]);
  useEffect(() => {
    markers.current.forEach((pin, id) =>
      pin.getElement().setAttribute("aria-pressed", String(id === selected)),
    );
  }, [selected, district, overlay]);
  useEffect(() => {
    if (ready) focusRoad.current(road);
  }, [ready, road]);
  const selectedRoad = district.edges.find((edge) => edge.id === road);
  return (
    <>
      {!failed && (
        <div className="road-focus">
          <label>
            Inspect a road
            <select
              disabled={!ready}
              value={road}
              onChange={(e) => setRoad(e.target.value)}
            >
              <option value="">Entire district</option>
              {district.edges.map((edge) => (
                <option key={edge.id} value={edge.id}>
                  {edge.id} — {status(edge.id, edge.boundary)}
                </option>
              ))}
            </select>
          </label>
          {selectedRoad && (
            <p aria-live="polite">
              {
                district.locations.find((p) => p.id === selectedRoad.source)
                  ?.name
              }{" "}
              →{" "}
              {
                district.locations.find((p) => p.id === selectedRoad.target)
                  ?.name
              }{" "}
              ·{" "}
              {layer?.signals.find((s) => s.edge === road)?.reason ??
                (layer ? "No radar signal" : "Radar unavailable")}
            </p>
          )}
        </div>
      )}
      <div
        ref={host}
        className="canvas"
        hidden={failed}
        role="region"
        aria-label="Study map"
      />
      <div className="current">
        <div
          aria-label="Map key"
          role="group"
          style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px" }}
        >
          {Object.entries({ ...roads, ...(layer ? water : {}) }).map(
            ([name, color]) => (
              <span key={name}>
                <span aria-hidden style={{ color }}>
                  ■{" "}
                </span>
                {name}
              </span>
            ),
          )}
        </div>
        {layer ? (
          <p>
            {layer.source} · Observed {layer.captured_at} ·{" "}
            {observationAge(layer.captured_at, district.clock)} · Available{" "}
            {layer.available_at}
          </p>
        ) : (
          <p>
            {overlay === undefined
              ? "Loading radar…"
              : current
                ? "No radar available at this exercise time."
                : "Radar unavailable for this revision."}
          </p>
        )}
        <strong>
          Last reported fleet positions · revision {district.version}
        </strong>
        <ul aria-label="Fleet positions">
          {district.vehicles.map((v) => (
            <li key={v.id}>
              {v.id} ·{" "}
              {district.locations.find((p) => p.id === v.location)?.name ??
                "Position unknown"}{" "}
              · Capacity {v.capacity} kits
            </li>
          ))}
        </ul>
        {warnings.length > 0 && (
          <section aria-label="Warning history">
            <h3>Warning history</h3>
            <p>
              Newest reports first. Check current road status before planning.
            </p>
            <ol>
              {warnings.map((entry, index) => (
                <li key={entry.ingested_at + index}>
                  <strong>
                    {entry.edge_id} · {entry.source} · {entry.observer}
                  </strong>
                  <br />
                  {entry.reason}
                  <br />
                  <time dateTime={entry.captured_at}>{entry.captured_at}</time>
                  {" · "}
                  {observationAge(entry.captured_at, district.clock)}
                </li>
              ))}
            </ol>
          </section>
        )}
        <details>
          <summary>Road status and radar observations</summary>
          <ul>
            {district.edges.map((e) => (
              <li key={e.id}>
                {e.id} · {status(e.id, e.boundary)}
                {e.boundary ? " (boundary)" : ""} ·{" "}
                {layer?.signals.find((s) => s.edge === e.id)?.reason ??
                  (layer ? "No radar signal" : "Radar unavailable")}
              </li>
            ))}
          </ul>
        </details>
      </div>
      {failed && (
        <p role="status">Map unavailable. Use the location directory.</p>
      )}
    </>
  );
}
