import { useEffect, useRef, useState } from "react";
import {
  Map as LibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  type ImageSource,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "./atlas.css";

setWorkerUrl(workerUrl);

const asset = "/atlas-data/";
type Coordinate = [number, number];
type Scene = "optical" | "before" | "after";
export type AtlasManifest = {
  bounds: [number, number, number, number];
  route?: { length_m: number; from: Coordinate; to: Coordinate };
  optical?: { date: string; attribution: string };
};

export default function Atlas({ manifest }: { manifest: AtlasManifest }) {
  const [scene, setScene] = useState<Scene>(
    manifest.optical ? "optical" : "after",
  );
  const [water, showWater] = useState(true);
  const [roads, showRoads] = useState(true);
  const [route, showRoute] = useState(Boolean(manifest.route));
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<LibreMap | null>(null);
  const endpoints = useRef<Marker[]>([]);
  const [west, south, east, north] = manifest.bounds;
  const initial = manifest.optical ? "optical" : "after";

  function fit() {
    map.current?.fitBounds(manifest.bounds, { padding: 48, duration: 350 });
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
        fitBoundsOptions: { padding: 48, duration: 0 },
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
            ...(manifest.route
              ? { route: { type: "geojson", data: asset + "route.geojson" } }
              : {}),
          },
          layers: [
            {
              id: "background",
              type: "background",
              paint: { "background-color": "#101d24" },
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
              paint: { "raster-opacity": 0.76, "raster-fade-duration": 0 },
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
            ...(manifest.route
              ? ([
                  {
                    id: "route-outline",
                    type: "line",
                    source: "route",
                    layout: { "line-cap": "round", "line-join": "round" },
                    paint: {
                      "line-color": "#102324",
                      "line-width": 9,
                      "line-opacity": 0.94,
                    },
                  },
                  {
                    id: "route",
                    type: "line",
                    source: "route",
                    layout: { "line-cap": "round", "line-join": "round" },
                    paint: { "line-color": "#ffbf59", "line-width": 4.5 },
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
      if (!manifest.route) return;
      endpoints.current = [manifest.route.from, manifest.route.to].map(
        (coords, index) => {
          const element = document.createElement("div");
          element.className = "atlas-endpoint";
          element.textContent = index === 0 ? "A" : "B";
          element.setAttribute("aria-hidden", "true");
          return new Marker({ element }).setLngLat(coords).addTo(instance);
        },
      );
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

  return (
    <article className="sat-atlas">
      <div className="sat-atlas-heading">
        <div>
          <small>Earth observation / Kerala, India</small>
          <h1>Kuttanad Flood Atlas</h1>
          <p>August 2018 flood · Retrospective satellite and road study</p>
        </div>
        <button className="atlas-fit" onClick={fit} disabled={!ready}>
          Fit study area
        </button>
      </div>
      <div className="atlas-grid">
        <div className="atlas-map-panel">
          <div
            className="atlas-map"
            ref={host}
            role="region"
            aria-label="Kuttanad satellite map"
            data-ready={ready}
          />
          <div className="atlas-map-tag">
            {scene === "optical"
              ? "SENTINEL‑2 · NATURAL COLOR"
              : "SENTINEL‑1 · VV RADAR"}
          </div>
          {error && (
            <p className="atlas-error" role="alert">
              {error}
            </p>
          )}
          <p className="atlas-attribution">
            Contains modified Copernicus Sentinel data · Microsoft Planetary
            Computer · EC JRC/Google water history ·{" "}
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
          <small>Map controls</small>
          <h2>Imagery</h2>
          <div className="atlas-scenes" aria-label="Satellite scene">
            {manifest.optical && (
              <button
                aria-pressed={scene === "optical"}
                onClick={() => setScene("optical")}
              >
                <strong>Natural color</strong>
                <span>Sentinel‑2 · {manifest.optical.date}</span>
              </button>
            )}
            <button
              aria-pressed={scene === "before"}
              onClick={() => setScene("before")}
            >
              <strong>Reference radar</strong>
              <span>Sentinel‑1 · 28 Jul 2018</span>
            </button>
            <button
              aria-pressed={scene === "after"}
              onClick={() => setScene("after")}
            >
              <strong>Flood event</strong>
              <span>Sentinel‑1 · 21 Aug 2018</span>
            </button>
          </div>
          <h2>Overlays</h2>
          <label className="atlas-toggle">
            <input
              type="checkbox"
              checked={water}
              onChange={(event) => showWater(event.target.checked)}
            />
            <i className="atlas-swatch atlas-swatch-water" />
            Potential new water · 21 Aug vs 28 Jul 2018
          </label>
          <label className="atlas-toggle">
            <input
              type="checkbox"
              checked={roads}
              onChange={(event) => showRoads(event.target.checked)}
            />
            <i className="atlas-swatch atlas-swatch-roads" />
            OpenStreetMap roads
          </label>
          {manifest.route && (
            <>
              <label className="atlas-toggle">
                <input
                  type="checkbox"
                  checked={route}
                  onChange={(event) => showRoute(event.target.checked)}
                />
                <i className="atlas-swatch atlas-swatch-route" />
                Illustrative route
              </label>
              <div className="atlas-route-card">
                <small>OSM network path · A → B</small>
                <strong>
                  {(manifest.route.length_m / 1000).toFixed(1)} km
                </strong>
                <span>Mapped road geometry · Access unverified</span>
              </div>
            </>
          )}
          <p className="atlas-caveat">
            Modern roads, historical flood. Water candidates come from radar
            change detection. Road passability requires independent field
            evidence.
          </p>
        </div>
      </div>
    </article>
  );
}
