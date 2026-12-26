import { useEffect, useRef, useState } from "react";
import {
  Map as LibreMap,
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

const asset = "/atlas-data/";
type Scene = "optical" | "before" | "after";
export type AtlasManifest = {
  routing?: boolean;
  bounds: [number, number, number, number];
  route?: { length_m: number; from: Coordinate; to: Coordinate };
  optical?: { date: string; attribution: string };
};

export default function Atlas({
  manifest,
  token,
}: {
  manifest: AtlasManifest;
  token: string;
}) {
  const [scene, setScene] = useState<Scene>(
    manifest.optical ? "optical" : "after",
  );
  const [water, showWater] = useState(true);
  const [roads, showRoads] = useState(true);
  const [route, showRoute] = useState(true);
  const [planned, setPlanned] = useState<Route | null>();
  const [picking, setPicking] = useState<"start" | "end" | null>(null);
  const [picked, setPicked] = useState<{
    endpoint: "start" | "end";
    point: Coordinate;
  }>();
  const from =
    planned?.coordinates[0] ??
    (planned === undefined ? manifest.route?.from : undefined);
  const to =
    planned?.coordinates.at(-1) ??
    (planned === undefined ? manifest.route?.to : undefined);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<LibreMap | null>(null);
  const endpoints = useRef<Marker[]>([]);
  const [west, south, east, north] = manifest.bounds;
  const initial = manifest.optical ? "optical" : "after";

  function fit() {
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
              url: asset + initial + ".png",
              coordinates,
            },
            water: { type: "image", url: asset + "water.png", coordinates },
            roads: { type: "geojson", data: asset + "roads.geojson" },
            ...(manifest.route || manifest.routing
              ? {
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
              paint: { "background-color": "#192824" },
            },
            {
              id: "imagery",
              type: "raster",
              source: "imagery",
              paint: { "raster-fade-duration": 0 },
            },
            {
              id: "water",
              type: "raster",
              source: "water",
              paint: { "raster-opacity": 0.58, "raster-fade-duration": 0 },
            },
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
                      "line-color": "#102324",
                      "line-width": 6.5,
                      "line-opacity": 0.94,
                    },
                  },
                  {
                    id: "route",
                    type: "line",
                    source: "route",
                    layout: { "line-cap": "round", "line-join": "round" },
                    paint: { "line-color": "#ffbf59", "line-width": 3.6 },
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
  }, [manifest, initial, west, south, east, north]);

  useEffect(() => {
    if (!ready) return;
    const source = map.current?.getSource("imagery") as ImageSource | undefined;
    source?.updateImage({ url: asset + scene + ".png" });
  }, [ready, scene]);

  useEffect(() => {
    if (!ready) return;
    for (const [layer, visible] of [
      ["water", water],
      ["roads", roads],
      ["route-outline", route],
      ["route", route],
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
    if (window.matchMedia("(max-width: 780px)").matches)
      host.current?.scrollIntoView({ block: "center" });
    const select = (event: { lngLat: { lng: number; lat: number } }) => {
      setPicked({
        endpoint: picking,
        point: [event.lngLat.lng, event.lngLat.lat],
      });
      setPicking(null);
    };
    instance.on("click", select);
    return () => {
      canvas.style.cursor = "";
      instance.off("click", select);
    };
  }, [ready, picking]);

  useEffect(() => {
    const instance = map.current;
    if (!ready || !instance) return;
    const source = instance.getSource("route") as GeoJSONSource | undefined;
    if (source) {
      if (planned === undefined && manifest.route)
        source.setData(asset + "route.geojson");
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
    endpoints.current.forEach((marker) => marker.remove());
    endpoints.current = [from, to].flatMap((coords, index) => {
      if (!coords) return [];
      const element = document.createElement("div");
      element.className = "atlas-endpoint";
      element.textContent = index === 0 ? "A" : "B";
      element.setAttribute("aria-hidden", "true");
      element.hidden = !route;
      return [new Marker({ element }).setLngLat(coords).addTo(instance)];
    });
  }, [ready, manifest.route, planned, from, to, route]);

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
    {
      id: "before",
      name: "Reference radar",
      source: "Sentinel-1 VV",
      date: "2018-07-28",
    },
    {
      id: "after",
      name: "Flood event",
      source: "Sentinel-1 VV",
      date: "2018-08-21",
    },
  ];
  const selected = scenes.find((item) => item.id === scene)!;

  return (
    <article className="sat-atlas">
      <div className="sat-atlas-heading">
        <div>
          <h1>Kuttanad Flood Atlas</h1>
          <p>
            Kerala, India <span aria-hidden="true">/</span> August 2018 flood
          </p>
        </div>
        <button className="atlas-fit" onClick={fit} disabled={!ready}>
          Fit study area
        </button>
      </div>
      <div className="atlas-grid">
        <div className="atlas-map-panel">
          <div className="atlas-canvas">
            <div
              className="atlas-map"
              ref={host}
              role="region"
              aria-label="Kuttanad satellite map"
              data-ready={ready}
            />
            <div className="atlas-map-tag">
              <strong>{selected.source}</strong>
              <time dateTime={selected.date}>{selected.date}</time>
            </div>
            {error && (
              <p className="atlas-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <p className="atlas-attribution">
            Modified Copernicus Sentinel data via Microsoft Planetary Computer ·
            EC JRC/Google water history ·{" "}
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
            <RoutePlanner
              token={token}
              from={manifest.route?.from}
              to={manifest.route?.to}
              picking={picking}
              setPicking={setPicking}
              picked={picked}
              onRoute={setPlanned}
            />
          )}
          <div className="atlas-panel-group">
            <h2>Imagery</h2>
            <div className="atlas-scenes" aria-label="Satellite scene">
              {scenes.map((item) => (
                <button
                  key={item.id}
                  aria-pressed={scene === item.id}
                  onClick={() => setScene(item.id)}
                >
                  <strong>{item.name}</strong>
                  <span>
                    {item.source} · {item.date}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="atlas-panel-group">
            <h2>Map layers</h2>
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
              The modern OpenStreetMap extract models direction and tagged
              access. Turn restrictions, bridge clearance and current access are
              not verified. Distances sum WGS84 road segments. Exposure lengths
              sample the radar grid about every 8 m. The potential new water
              layer estimates change between the two historical radar scenes.
              Field evidence is required to verify access.
            </p>
          </details>
        </div>
      </div>
    </article>
  );
}
