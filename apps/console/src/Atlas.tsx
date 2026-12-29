import { useCallback, useEffect, useRef, useState } from "react";
import {
  Map as LibreMap,
  LngLatBounds,
  Marker,
  NavigationControl,
  ScaleControl,
  type GeoJSONSource,
  type ImageSource,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "./atlas.css";
import RoutePlanner, { type Coordinate, type Route } from "./AtlasRouter";

setWorkerUrl(workerUrl);

export type AtlasRegion = { id: string; name: string; state: string };
type Scene = "optical" | "before" | "after";
export type AtlasManifest = {
  routing?: boolean;
  exposure_method?: string;
  dataset_version?: string;
  id?: string;
  name?: string;
  state?: string;
  before?: { captured_at?: string };
  after?: { captured_at?: string };
  water?: object;
  bounds: [number, number, number, number];
  route?: { length_m: number; from: Coordinate; to: Coordinate };
  optical?: { date: string; attribution: string };
};

export default function Atlas({
  manifest,
  token,
  regions,
  region,
  onRegion,
}: {
  manifest: AtlasManifest;
  token: string;
  regions: AtlasRegion[];
  region: string;
  onRegion: (region: string) => void;
}) {
  const asset =
    "/atlas-data/" +
    (region === "legacy" ? "" : encodeURIComponent(region) + "/");
  const assetUrl = useCallback(
    (file: string) =>
      asset +
      file +
      (manifest.dataset_version
        ? "?v=" + encodeURIComponent(manifest.dataset_version)
        : ""),
    [asset, manifest.dataset_version],
  );
  const baseline = region === "legacy";
  const hasWater = baseline || Boolean(manifest.water);
  const name = manifest.name ?? "Kuttanad";
  const state = manifest.state ?? "Kerala";
  const [panel, setPanel] = useState(manifest.routing ? "route" : "layers");
  const [scene, setScene] = useState<Scene>(
    manifest.optical ? "optical" : "after",
  );
  const [water, showWater] = useState(hasWater);
  const updatePlanned = useCallback((next: Route | null) => {
    setPlanned(next);
    setHighlighted(null);
    if (next) showRoute(true);
  }, []);
  const [roads, showRoads] = useState(true);
  const [route, showRoute] = useState(true);
  const [planned, setPlanned] = useState<Route | null>();
  const [picking, setPicking] = useState<"start" | "end" | null>(null);
  const [picked, setPicked] = useState<{
    endpoint: "start" | "end";
    point: Coordinate;
  }>();
  const [draft, setDraft] = useState<[Coordinate?, Coordinate?]>([]);
  const [highlighted, setHighlighted] = useState<number | null>(null);
  const from =
    planned?.coordinates[0] ??
    (planned === undefined ? manifest.route?.from : draft[0]);
  const to =
    planned?.coordinates.at(-1) ??
    (planned === undefined ? manifest.route?.to : draft[1]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<LibreMap | null>(null);
  const endpoints = useRef<Marker[]>([]);
  const [west, south, east, north] = manifest.bounds;
  const initial = manifest.optical ? "optical" : "after";

  function fit() {
    setHighlighted(null);
    map.current?.fitBounds(manifest.bounds, { padding: 18, duration: 350 });
  }

  useEffect(() => {
    const coordinates: [Coordinate, Coordinate, Coordinate, Coordinate] = [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
    ];
    let instance: LibreMap;
    try {
      instance = new LibreMap({
        container: host.current!,
        bounds: manifest.bounds,
        fitBoundsOptions: { padding: 18, duration: 0 },
        minZoom: 9,
        maxZoom: 17,
        renderWorldCopies: false,
        dragRotate: false,
        touchPitch: false,
        attributionControl: false,
        style: {
          version: 8,
          sources: {
            imagery: {
              type: "image",
              url: assetUrl(initial + ".png"),
              coordinates,
            },
            ...(hasWater
              ? {
                  water: {
                    type: "image",
                    url: assetUrl("water.png"),
                    coordinates,
                  },
                }
              : {}),
            roads: { type: "geojson", data: assetUrl("roads.geojson") },
            ...(manifest.route || manifest.routing
              ? {
                  inspection: {
                    type: "geojson",
                    data: { type: "FeatureCollection", features: [] },
                  },
                  route: {
                    type: "geojson",
                    data: { type: "FeatureCollection", features: [] },
                  },
                }
              : {}),
          },
          layers: [
            {
              id: "background",
              type: "background",
              paint: { "background-color": "#e9f1ff" },
            },
            {
              id: "imagery",
              type: "raster",
              source: "imagery",
              paint: { "raster-fade-duration": 0 },
            },
            ...(hasWater
              ? ([
                  {
                    id: "water",
                    type: "raster",
                    source: "water",
                    paint: {
                      "raster-opacity": 0.58,
                      "raster-fade-duration": 0,
                    },
                  },
                ] as const)
              : []),
            {
              id: "roads",
              type: "line",
              source: "roads",
              paint: {
                "line-color": [
                  "match",
                  ["get", "highway"],
                  ["primary", "secondary"],
                  "#f3ce91",
                  "#e1ddd2",
                ],
                "line-opacity": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  10,
                  0.32,
                  14,
                  0.88,
                ],
                "line-width": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  10,
                  0.45,
                  15,
                  1.9,
                ],
              },
            },
            ...(manifest.route || manifest.routing
              ? ([
                  {
                    id: "route-outline",
                    type: "line",
                    source: "route",
                    layout: { "line-cap": "round", "line-join": "round" },
                    paint: {
                      "line-color": "#ffffff",
                      "line-width": 6.5,
                      "line-opacity": 0.94,
                    },
                  },
                  {
                    id: "route",
                    type: "line",
                    source: "route",
                    layout: { "line-cap": "round", "line-join": "round" },
                    paint: { "line-color": "#155eef", "line-width": 3.6 },
                  },
                  {
                    id: "inspected-segment",
                    type: "line",
                    source: "inspection",
                    layout: { "line-cap": "round" },
                    paint: { "line-color": "#f58517", "line-width": 6 },
                  },
                ] as const)
              : []),
          ],
        },
      });
    } catch {
      setError("The atlas needs a browser with WebGL enabled.");
      return;
    }
    map.current = instance;
    instance.addControl(
      new NavigationControl({ showCompass: false }),
      "top-right",
    );
    instance.addControl(new ScaleControl({ maxWidth: 105 }), "bottom-right");
    instance.on("error", () =>
      setError("A map layer could not load. Reload the atlas to try again."),
    );
    instance.once("load", () => {
      setReady(true);
    });
    return () => {
      endpoints.current.forEach((marker) => marker.remove());
      endpoints.current = [];
      map.current = null;
      instance.remove();
    };
  }, [manifest, initial, west, south, east, north, assetUrl, hasWater]);

  const loadedScene = useRef(initial);
  useEffect(() => {
    if (!ready || loadedScene.current === scene) return;
    loadedScene.current = scene;
    const source = map.current?.getSource("imagery") as ImageSource | undefined;
    source?.updateImage({ url: assetUrl(scene + ".png") });
  }, [ready, scene, assetUrl]);

  useEffect(() => {
    if (!ready) return;
    for (const [layer, visible] of [
      ["water", water],
      ["roads", roads],
      ["route-outline", route],
      ["route", route],
      ["inspected-segment", route],
    ] as const) {
      if (map.current?.getLayer(layer))
        map.current.setLayoutProperty(
          layer,
          "visibility",
          visible ? "visible" : "none",
        );
    }
    endpoints.current.forEach((marker) => {
      marker.getElement().hidden = !route;
    });
  }, [ready, water, roads, route]);

  useEffect(() => {
    const instance = map.current;
    if (!ready || !instance || !picking) return;
    const canvas = instance.getCanvas();
    canvas.style.cursor = "crosshair";
    if (window.matchMedia("(max-width: 820px)").matches)
      host.current?.scrollIntoView({ block: "center" });
    const select = (event: { lngLat: { lng: number; lat: number } }) => {
      setPicked({
        endpoint: picking,
        point: [event.lngLat.lng, event.lngLat.lat],
      });
      setPicking(null);
    };
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPicking(null);
    };
    document.addEventListener("keydown", cancel);
    instance.on("click", select);
    return () => {
      canvas.style.cursor = "";
      document.removeEventListener("keydown", cancel);
      instance.off("click", select);
    };
  }, [ready, picking]);

  useEffect(() => {
    const instance = map.current;
    if (!ready || !instance) return;
    const source = instance.getSource("route") as GeoJSONSource | undefined;
    if (source) {
      if (planned === undefined && manifest.route)
        source.setData(assetUrl("route.geojson"));
      else
        source.setData({
          type: "FeatureCollection",
          features: planned
            ? [
                {
                  type: "Feature",
                  properties: {},
                  geometry: {
                    type: "LineString",
                    coordinates: planned.coordinates,
                  },
                },
              ]
            : [],
        });
    }
  }, [ready, manifest.route, planned, assetUrl]);

  useEffect(() => {
    if (!ready) return;
    const source = map.current?.getSource("inspection") as
      GeoJSONSource | undefined;
    source?.setData({
      type: "FeatureCollection",
      features:
        planned && highlighted !== null
          ? [
              {
                type: "Feature",
                properties: {},
                geometry: {
                  type: "LineString",
                  coordinates: planned.coordinates.slice(
                    highlighted,
                    highlighted + 2,
                  ),
                },
              },
            ]
          : [],
    });
  }, [ready, planned, highlighted]);

  useEffect(() => {
    const instance = map.current;
    if (!ready || !instance) return;
    endpoints.current.forEach((marker) => marker.remove());
    endpoints.current = [from, to].flatMap((coords, index) => {
      if (!coords) return [];
      const element = document.createElement("div");
      element.className = "atlas-endpoint";
      element.textContent = index === 0 ? "A" : "B";
      element.setAttribute("aria-hidden", "true");
      element.hidden = !route;
      const endpoint = index === 0 ? "start" : "end";
      const draggable = Boolean(
        manifest.routing && panel === "route" && !picking,
      );
      if (draggable)
        element.title =
          "Drag to move " + (index === 0 ? "start" : "destination");
      const marker = new Marker({ element, draggable })
        .setLngLat(coords)
        .addTo(instance);
      marker.on("dragend", () => {
        const { lng, lat } = marker.getLngLat();
        if (lng < west || lng > east || lat < south || lat > north) {
          marker.setLngLat(coords);
          return;
        }
        setPicked({ endpoint, point: [lng, lat] });
      });
      return [marker];
    });
  }, [
    ready,
    manifest.routing,
    from,
    to,
    route,
    picking,
    panel,
    west,
    east,
    south,
    north,
  ]);

  const scenes: { id: Scene; name: string; source: string; date: string }[] = [
    ...(manifest.optical
      ? [
          {
            id: "optical" as const,
            name: "Natural color",
            source: "Sentinel-2",
            date: manifest.optical.date,
          },
        ]
      : []),
    ...(baseline || manifest.before
      ? [
          {
            id: "before" as const,
            name: "Reference radar",
            source: "Sentinel-1 VV",
            date: manifest.before?.captured_at?.slice(0, 10) ?? "2018-07-28",
          },
        ]
      : []),
    ...(baseline || manifest.after
      ? [
          {
            id: "after" as const,
            name: "Flood event",
            source: "Sentinel-1 VV",
            date: manifest.after?.captured_at?.slice(0, 10) ?? "2018-08-21",
          },
        ]
      : []),
  ];
  const selected = scenes.find((item) => item.id === scene)!;

  return (
    <article className="sat-atlas">
      <div className="sat-atlas-heading">
        <div>
          <h1>{name}</h1>
          <p>
            {state}, India <span aria-hidden="true">/</span>{" "}
            {hasWater
              ? "Historical flood analysis"
              : "Satellite and road study"}
          </p>
        </div>
        <div className="atlas-toolbar">
          {regions.length > 0 && (
            <label className="atlas-region-label">
              <span>Study area</span>
              <select
                value={region}
                onChange={(event) => onRegion(event.target.value)}
              >
                {regions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}, {item.state}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="atlas-fit" onClick={fit} disabled={!ready}>
            Fit study area
          </button>
        </div>
      </div>
      <div className="atlas-grid">
        <div className="atlas-map-panel">
          {scenes.length > 1 && (
            <div
              role="group"
              className="atlas-scenes"
              aria-label="Satellite scene"
            >
              {scenes.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  title={item.source + " · " + item.date}
                  aria-pressed={scene === item.id}
                  disabled={!ready}
                  onClick={() => setScene(item.id)}
                >
                  {item.name}
                </button>
              ))}
            </div>
          )}
          <div className="atlas-canvas">
            <div
              className="atlas-map"
              ref={host}
              role="region"
              aria-label={name + " satellite map"}
              data-ready={ready}
            />
            <div className="atlas-map-tag">
              <strong>{selected.source}</strong>
              <time dateTime={selected.date}>{selected.date}</time>
            </div>
            {picking && (
              <div className="atlas-map-hint">
                Pick {picking === "start" ? "start" : "destination"}
                <button type="button" onClick={() => setPicking(null)}>
                  Cancel
                </button>
              </div>
            )}
            {!picking && highlighted !== null && route && (
              <div className="atlas-map-hint">
                <span className="atlas-segment-key" />
                Segment {highlighted + 1}
                <button type="button" onClick={() => setHighlighted(null)}>
                  Clear highlight
                </button>
              </div>
            )}
            {error && (
              <p className="atlas-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <p className="atlas-attribution">
            Modified Copernicus Sentinel data via Microsoft Planetary Computer ·{" "}
            {hasWater && "EC JRC/Google water history · "}
            <a
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noreferrer"
            >
              © OpenStreetMap contributors
            </a>
          </p>
        </div>
        <div className="atlas-panel">
          {manifest.routing && (
            <div className="atlas-panel-tabs" aria-label="Map tools">
              <button
                aria-pressed={panel === "route"}
                onClick={() => setPanel("route")}
              >
                Route planner
              </button>
              <button
                aria-pressed={panel === "layers"}
                onClick={() => {
                  setPicking(null);
                  setPanel("layers");
                }}
              >
                Map layers
              </button>
            </div>
          )}
          {!hasWater && (
            <p className="atlas-coverage">
              No radar comparison for this study area. Water exposure cannot be
              assessed here.
            </p>
          )}
          <div hidden={panel !== "route"}>
            {manifest.routing && (
              <RoutePlanner
                bounds={manifest.bounds}
                token={token}
                region={region === "legacy" ? undefined : region}
                radar={hasWater}
                datasetVersion={manifest.dataset_version}
                from={manifest.route?.from}
                to={manifest.route?.to}
                picking={picking}
                setPicking={setPicking}
                picked={picked}
                onRoute={updatePlanned}
                preview={setDraft}
                highlighted={route ? highlighted : null}
                focus={(points, segment) => {
                  setHighlighted(segment ?? null);
                  const extent = new LngLatBounds();
                  points.forEach((point) => extent.extend(point));
                  showRoute(true);
                  map.current?.fitBounds(extent, {
                    padding: 40,
                    maxZoom: 17,
                    duration: 350,
                  });
                  if (window.matchMedia("(max-width: 820px)").matches)
                    host.current?.scrollIntoView({ block: "center" });
                }}
              />
            )}
          </div>
          <div hidden={panel !== "layers"}>
            <div className="atlas-panel-group">
              <h2>Map layers</h2>
              {hasWater && (
                <label className="atlas-toggle">
                  <i
                    className="atlas-swatch atlas-swatch-water"
                    aria-hidden="true"
                  />
                  <span>
                    Potential new water
                    <span className="atlas-meta">21 Aug vs 28 Jul 2018</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={water}
                    onChange={(event) => showWater(event.target.checked)}
                  />
                </label>
              )}
              <label className="atlas-toggle">
                <i
                  className="atlas-swatch atlas-swatch-roads"
                  aria-hidden="true"
                />
                <span>OpenStreetMap roads</span>
                <input
                  type="checkbox"
                  checked={roads}
                  onChange={(event) => showRoads(event.target.checked)}
                />
              </label>
              {(manifest.route || manifest.routing) && (
                <label className="atlas-toggle">
                  <i
                    className="atlas-swatch atlas-swatch-route"
                    aria-hidden="true"
                  />
                  <span>Show route</span>
                  <input
                    type="checkbox"
                    checked={route}
                    onChange={(event) => showRoute(event.target.checked)}
                  />
                </label>
              )}
            </div>
          </div>
          {manifest.route && planned === undefined && (
            <div className="atlas-panel-group atlas-route-card">
              <h2>Route A to B</h2>
              <p className="atlas-distance">
                {(manifest.route.length_m / 1000).toFixed(1)} <span>km</span>
              </p>
              <p>Mapped road distance · Passability unverified</p>
            </div>
          )}
          <details className="atlas-panel-group atlas-notes">
            <summary>Data and limits</summary>
            <p>
              Routes follow mapped directions and tagged access. Turn
              restrictions, bridge clearance and current road conditions remain
              unverified. Distance follows WGS84 road segments.{" "}
              {hasWater
                ? (manifest.exposure_method === "grid-intersections"
                    ? "Evidence lengths follow the exact raster cell crossings. "
                    : "Historical water evidence is sampled at intervals of up to 8 m. ") +
                  "Field evidence is required to verify access."
                : "This area has no paired radar comparison, so water exposure is unavailable."}
            </p>
          </details>
        </div>
      </div>
    </article>
  );
}
