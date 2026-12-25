import { useEffect, useRef, useState } from "react";
import {
  Map as LibreMap,
  Marker,
  NavigationControl,
  LngLatBounds,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { District } from "./district";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

setWorkerUrl(workerUrl);

type Props = {
  district: District;
  selected: string;
  select: (id: string) => void;
};

export default function StudyMap({ district, selected, select }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const markers = useRef(new Map<string, Marker>());
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const locations = new Map(
      district.locations.map((p) => [p.id, [p.lon, p.lat] as [number, number]]),
    );
    const bounds = new LngLatBounds();
    locations.forEach((point) => bounds.extend(point));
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
                  return {
                    type: "Feature",
                    geometry: {
                      type: "LineString",
                      coordinates: [start, ...via, end],
                    },
                    properties: {},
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
              id: "casing",
              type: "line",
              source: "roads",
              paint: { "line-color": "#fff", "line-width": 8 },
            },
            {
              id: "links",
              type: "line",
              source: "roads",
              paint: { "line-color": "#59818d", "line-width": 3 },
            },
          ],
        },
      });
    } catch {
      setFailed(true);
      return;
    }
    map.once("load", () => (map.getContainer().dataset.ready = "true"));
    map.addControl(new NavigationControl({ showCompass: false }));
    const pins = markers.current;
    district.locations.forEach((p, i) => {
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
      pins.clear();
      map.remove();
    };
  }, [district, select]);
  useEffect(() => {
    markers.current.forEach((pin, id) =>
      pin.getElement().setAttribute("aria-pressed", String(id === selected)),
    );
  }, [selected, district]);
  return (
    <>
      <div
        ref={host}
        className="canvas"
        hidden={failed}
        role="region"
        aria-label="Study map"
      />
      {failed && (
        <p role="status">Map unavailable. Use the location directory.</p>
      )}
    </>
  );
}
