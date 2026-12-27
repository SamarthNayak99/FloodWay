import { useEffect, useMemo, useRef, useState } from "react";
import { Map as MapLibre, LngLatBounds, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { type District, type Route } from "../district";
import { type Access, roadState, place, road, title } from "./model";
setWorkerUrl(workerUrl);
type Props = {
  d: District;
  access?: Access;
  route?: Route;
  selected?: string;
  edge: string;
  inspect: (s: string) => void;
  pin: (s: string) => void;
  preview: boolean;
  error?: string;
};
const day = {
  verified: "#147566",
  unknown: "#586979",
  review: "#9f5700",
  closed: "#b62a42",
  route: "#195ac5",
};
const night = {
  verified: "#70d6ba",
  unknown: "#a4bad2",
  review: "#ffb368",
  closed: "#ff8293",
  route: "#57b6ff",
};
const via: Record<string, number[][]> = {
  detour: [
    [76.41, 9.4],
    [76.445, 9.4],
  ],
  service: [[76.385, 9.45]],
};
export default function Network({
  d,
  access,
  route,
  selected,
  edge,
  inspect,
  pin,
  preview,
  error,
}: Props) {
  const [dark, setDark] = useState(true);
  const palette = dark ? night : day;
  const edgeBorder = dark ? "#0a1b2d" : "white";
  const host = useRef<HTMLDivElement>(null),
    ref = useRef<MapLibre | null>(null);
  const [failed, fail] = useState(false),
    [frame, paint] = useState(0),
    [layers, menu] = useState(false);
  const [water, setWater] = useState(true),
    [names, setNames] = useState(true),
    [fleet, setFleet] = useState(true);
  const points = useMemo(
    () =>
      new Map(
        d.locations.map((p) => [p.id, [p.lon, p.lat] as [number, number]]),
      ),
    [d.locations],
  );
  const coordinates = JSON.stringify([...points.values()]);
  const bounds = useMemo(() => {
    const b = new LngLatBounds();
    for (const p of points.values()) b.extend(p);
    return b;
  }, [coordinates]);
  function fit() {
    const map = ref.current;
    if (!map || bounds.isEmpty()) return;
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    if (w > 100 && h > 120)
      map.fitBounds(bounds, {
        padding: {
          top: Math.min(90, h * 0.23),
          bottom: Math.min(110, h * 0.26),
          left: Math.min(78, w * 0.14),
          right: Math.min(78, w * 0.14),
        },
        duration: 0,
        maxZoom: 14,
      });
  }
  useEffect(() => {
    if (!host.current || bounds.isEmpty()) return;
    let map: MapLibre;
    try {
      map = new MapLibre({
        container: host.current,
        attributionControl: false,
        renderWorldCopies: false,
        dragRotate: false,
        touchPitch: false,
        style: {
          version: 8,
          sources: {},
          layers: [
            {
              id: "ground",
              type: "background",
              paint: { "background-color": "#eaf1ed" },
            },
          ],
        },
      });
    } catch {
      fail(true);
      return;
    }
    map.touchZoomRotate.disableRotation();
    ref.current = map;
    let raf = 0,
      previousWidth = 0;
    function draw() {
      if (!raf)
        raf = requestAnimationFrame(() => {
          paint((n) => n + 1);
          raf = 0;
        });
    }
    function resize() {
      if (!map.getContainer().clientWidth) return;
      map.resize();
      const width = map.getContainer().clientWidth;
      if (previousWidth !== width) {
        fit();
        previousWidth = width;
      }
      draw();
    }
    map.on("move", draw);
    map.once("load", resize);
    map.on("webglcontextlost", () => fail(true));
    const observer = new ResizeObserver(resize);
    observer.observe(host.current);
    resize();
    return () => {
      observer.disconnect();
      map.off("move", draw);
      map.remove();
      ref.current = null;
      cancelAnimationFrame(raf);
    };
  }, [bounds]);
  const map = ref.current;
  const layer =
    access?.layer &&
    Date.parse(access.layer.available_at) <= Date.parse(d.clock)
      ? access.layer
      : null;
  const project = (p: number[]) => map!.project([p[0], p[1]]);
  const xy = (p: number[]) => {
    const v = project(p);
    return v.x + "," + v.y;
  };
  const routeIds = route?.edges ?? [];
  const location = d.locations.find((p) => p.id === selected);
  const [focus, select] = useState("");
  return (
    <>
      <div
        ref={host}
        className="network"
        role="region"
        aria-label="Exercise schematic"
      />
      {failed || bounds.isEmpty() ? (
        <div className="map-fallback">
          <h3>Map unavailable</h3>
          <p>Use the district directory or inspect a directed road below.</p>
          {d.edges.map((e) => (
            <button
              className="road-row"
              key={e.id}
              onClick={() => inspect(e.id)}
            >
              {road(d, e)}
              <small>
                {title(e.id)} · {roadState(d, e)}
              </small>
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className={dark ? "mesh night" : "mesh"} />
          {map && frame > 0 && (
            <div className="map-overlay">
              <svg width="100%" height="100%" aria-hidden="true">
                <defs>
                  <pattern
                    id="water"
                    patternUnits="userSpaceOnUse"
                    width="8"
                    height="8"
                    patternTransform="rotate(40)"
                  >
                    <rect
                      width="8"
                      height="8"
                      fill={dark ? "#194468" : "#99d8e9"}
                    />
                    <path d="M0 0V8" stroke="#3a97b3" strokeWidth="2" />
                  </pattern>
                  <pattern
                    id="missing"
                    patternUnits="userSpaceOnUse"
                    width="7"
                    height="7"
                  >
                    <rect
                      width="7"
                      height="7"
                      fill={dark ? "#324359" : "#d9d4de"}
                    />
                    <circle cx="4" cy="4" r="1" fill="#786e80" />
                  </pattern>
                </defs>
                {water &&
                  layer?.cells?.map((cell, i) => (
                    <path
                      key={i}
                      d={cell.geometry.coordinates
                        .map((ring) => "M" + ring.map(xy).join("L") + "Z")
                        .join(" ")}
                      fillRule="evenodd"
                      fill={
                        cell.class === 1
                          ? "url(#water)"
                          : cell.class === 2
                            ? dark
                              ? "#1b5474"
                              : "#a8cdda"
                            : "url(#missing)"
                      }
                      opacity=".85"
                    />
                  ))}
                {d.edges.map((e) => {
                  const start = points.get(e.source),
                    end = points.get(e.target);
                  if (!start || !end) return null;
                  const path = access?.paths?.[e.id] ?? [
                    start,
                    ...(via[e.id] ?? []),
                    end,
                  ];
                  const status = roadState(d, e),
                    active = routeIds.includes(e.id) && status === "verified";
                  const color = active
                    ? palette.route
                    : (palette[status as keyof typeof palette] ??
                      palette.unknown);
                  const coords = path.map(xy).join(" ");
                  const index = Math.floor((path.length - 2) / 2),
                    a = project(path[index]),
                    b = project(path[index + 1]);
                  const transform =
                    "translate(" +
                    (a.x + b.x) / 2 +
                    " " +
                    (a.y + b.y) / 2 +
                    ")";
                  const highlight = edge === e.id || focus === e.id;
                  return (
                    <g
                      key={e.id}
                      className="edge"
                      onClick={() => inspect(e.id)}
                      onMouseEnter={() => select(e.id)}
                      onMouseLeave={() => select("")}
                    >
                      <title>{road(d, e) + " · " + status}</title>
                      <polyline
                        points={coords}
                        fill="none"
                        stroke={
                          highlight
                            ? "#f2c470"
                            : active && dark
                              ? "#27547b"
                              : edgeBorder
                        }
                        strokeWidth={highlight ? 13 : active ? 10 : 7}
                        strokeLinejoin="round"
                      />
                      <polyline
                        points={coords}
                        stroke={color}
                        fill="none"
                        strokeWidth={active ? 5.5 : 3.7}
                        strokeDasharray={
                          status === "closed"
                            ? "4 5"
                            : status === "review"
                              ? "9 5"
                              : status === "unknown"
                                ? "1 6"
                                : ""
                        }
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <g transform={transform}>
                        {status === "verified" ? (
                          <path
                            d="M-4 -5L4 0L-4 5"
                            transform={
                              "rotate(" +
                              (Math.atan2(b.y - a.y, b.x - a.x) * 180) /
                                Math.PI +
                              ")"
                            }
                            stroke={edgeBorder}
                            strokeWidth="2"
                            fill={color}
                          />
                        ) : (
                          <>
                            <circle
                              r="10"
                              fill={color}
                              stroke={edgeBorder}
                              strokeWidth="2"
                            />
                            <text
                              y="4"
                              textAnchor="middle"
                              fontSize="13"
                              fontWeight="bold"
                              fill={edgeBorder}
                            >
                              {status === "closed"
                                ? "×"
                                : status === "review"
                                  ? "!"
                                  : "?"}
                            </text>
                          </>
                        )}
                      </g>
                      <polyline
                        points={coords}
                        stroke="transparent"
                        fill="none"
                        strokeWidth="18"
                      />
                    </g>
                  );
                })}
              </svg>
              {d.locations.map((p) => {
                const pos = project(points.get(p.id)!),
                  trucks = d.vehicles.filter((v) => v.location === p.id);
                const isTarget = p.id === selected,
                  small = p.kind === "junction" || p.kind === "village";
                return (
                  <button
                    key={p.id}
                    className={"marker " + p.kind}
                    style={{ left: pos.x, top: pos.y }}
                    aria-label={"Locate " + p.name}
                    aria-pressed={isTarget}
                    onClick={() => pin(p.id)}
                  >
                    <span className="marker-icon">
                      {small
                        ? ""
                        : p.kind === "hospital"
                          ? "+"
                          : p.kind === "depot"
                            ? "▥"
                            : "⌂"}
                    </span>
                    {(names || isTarget) && (
                      <span className="marker-name">{p.name}</span>
                    )}
                    {fleet && trucks.length > 0 && (
                      <span className="truck">
                        {trucks.length === 1
                          ? title(trucks[0].id)
                          : trucks.length + " trucks"}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <div className="map-toolbar">
            <span>Exercise schematic</span>
            <button aria-expanded={layers} onClick={() => menu(!layers)}>
              Layers
            </button>
          </div>
          {layers && (
            <section className="layers">
              <h3>Map layers</h3>
              {(
                [
                  ["Dark map", dark, setDark],
                  ["Location names", names, setNames],
                  ["Truck positions", fleet, setFleet],
                  ["Radar observations", water, setWater],
                ] as const
              ).map(([label, value, toggle]) => (
                <label key={label}>
                  <input
                    type="checkbox"
                    checked={value}
                    onChange={(e) => toggle(e.target.checked)}
                  />
                  {label}
                </label>
              ))}
              <p>
                {layer
                  ? layer.source
                  : (error ?? "No radar at this exercise time.")}
              </p>
              {layer && (
                <>
                  <p>
                    Hatching · candidate water
                    <br />
                    Solid blue · prior water
                    <br />
                    Dots · missing coverage
                  </p>
                  <p>Radar alone cannot verify a road.</p>
                </>
              )}
              <button className="link" onClick={() => menu(false)}>
                Done
              </button>
            </section>
          )}
          <div className="zoom">
            <button
              aria-label="Zoom in"
              onClick={() => map?.zoomIn({ duration: 0 })}
            >
              +
            </button>
            <button
              aria-label="Zoom out"
              onClick={() => map?.zoomOut({ duration: 0 })}
            >
              −
            </button>
            <button aria-label="Fit network" onClick={fit}>
              Fit
            </button>
          </div>
          <div className="map-caption">
            {focus
              ? title(focus) +
                " · " +
                roadState(
                  d,
                  d.edges.find((e) => e.id === focus)!,
                )
              : route
                ? (preview ? "Preview" : "Recommended") +
                  " · " +
                  route.minutes +
                  " min"
                : (location?.name ?? "District network")}
          </div>
          <div className="legend">
            {Object.keys(palette).map((s) => (
              <span key={s}>
                <i className={"line " + s} />
                {s === "route" ? "Selected" : title(s)}
              </span>
            ))}
          </div>
        </>
      )}
    </>
  );
}
