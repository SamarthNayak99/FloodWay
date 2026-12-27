import { useEffect, useId, useRef, useState } from "react";
import { loadPack, width, height, type Pack } from "./pack";
import "./atlas.css";

export default function Atlas() {
  const [attempt, retry] = useState(0);
  const [pack, setPack] = useState<Pack | null>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController(),
      urls: string[] = [];
    const timer = setTimeout(() => controller.abort(), 15000);
    let active = true;
    loadPack(controller.signal, urls)
      .then((value) => {
        if (active) setPack(value);
      })
      .catch(() => {
        controller.abort();
        if (active) setError(true);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [attempt]);
  return (
    <article className="fw-atlas">
      <div className="compare-title">
        <div>
          <div className="compare-eyebrow">Kuttanad · Kerala</div>
          <h1>Flood atlas</h1>
        </div>
        <strong>
          Read-only ·{" "}
          {pack?.info.fixture ? "Synthetic example" : "Historical study"}
        </strong>
      </div>
      {pack ? (
        <Study pack={pack} />
      ) : (
        <div className="compare-empty">
          {error ? (
            <p role="alert">
              A local atlas file is missing or could not be verified. Check the
              pack and retry.
            </p>
          ) : pack === null ? (
            <p role="status">
              No local atlas installed. The relief exercise is still available
              in Operations.
            </p>
          ) : (
            <p role="status">Checking local map layers…</p>
          )}
          {(error || pack === null) && (
            <button
              onClick={() => {
                setError(false);
                setPack(undefined);
                retry((n) => n + 1);
              }}
            >
              Retry atlas
            </button>
          )}
        </div>
      )}
    </article>
  );
}

const scenes = ["Compare", "Before", "After", "Natural color"] as const;
const fit = { x: 0, y: 0, z: 1 };
function camera(x: number, y: number, z: number) {
  return {
    x: Math.max(0, Math.min(x, width - width / z)),
    y: Math.max(0, Math.min(y, height - height / z)),
    z,
  };
}
function Study({ pack }: { pack: Pack }) {
  const id = useId();
  const { info } = pack;
  const [scene, setScene] = useState<(typeof scenes)[number]>("Compare");
  const [split, setSplit] = useState(50);
  const [water, toggleWater] = useState(true),
    [roads, toggleRoads] = useState(true),
    [route, toggleRoute] = useState(false);
  const [view, setView] = useState(fit);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const { x, y, z } = view,
    w = width / z,
    h = height / z;
  const setZoom = (next: number) =>
    setView(
      camera(x + (w - width / next) / 2, y + (h - height / next) / 2, next),
    );
  const compare = scene === "Compare";
  const divider = x + (w * split) / 100;
  const first = scene === "Before" || compare;
  const showWater = scene === "After" || compare;
  const right = scene === "Natural color" ? "29 Jan 2018" : "21 Aug 2018";
  const pixels = width * height;
  return (
    <div className="compare-grid">
      <div className="compare-main">
        <div className="compare-bar">
          <div className="compare-scenes" role="group" aria-label="Atlas scene">
            {scenes
              .filter((s) => s !== "Natural color" || pack.optical)
              .map((s) => (
                <button
                  key={s}
                  aria-pressed={s === scene}
                  onClick={() => setScene(s)}
                >
                  {s}
                </button>
              ))}
          </div>
          <div className="compare-zoom">
            <button
              aria-label="Zoom out"
              disabled={z === 1}
              onClick={() => setZoom(z / 2)}
            >
              −
            </button>
            <button onClick={() => setView(fit)}>Fit study area</button>
            <button
              aria-label="Zoom in"
              disabled={z === 8}
              onClick={() => setZoom(z * 2)}
            >
              +
            </button>
          </div>
        </div>
        <div className="compare-mapstage">
          <svg
            viewBox={[x, y, w, h].join(" ")}
            tabIndex={0}
            role="region"
            aria-label="Kuttanad comparison map"
            aria-describedby={id + "help"}
            data-zoom={z}
            onPointerDown={(event) => {
              if (z === 1) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { x: event.clientX, y: event.clientY };
            }}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
            onPointerMove={(event) => {
              if (!drag.current) return;
              const { clientX, clientY } = event;
              const rect = event.currentTarget.getBoundingClientRect();
              const dx = ((drag.current.x - clientX) * w) / rect.width,
                dy = ((drag.current.y - clientY) * h) / rect.height;
              drag.current = { x: clientX, y: clientY };
              setView((v) => camera(v.x + dx, v.y + dy, v.z));
            }}
            onKeyDown={(event) => {
              const steps: Record<string, number[]> = {
                ArrowLeft: [-1, 0],
                ArrowRight: [1, 0],
                ArrowUp: [0, -1],
                ArrowDown: [0, 1],
              };
              const step = steps[event.key];
              if (step) {
                event.preventDefault();
                setView(
                  camera(x + (step[0] * w) / 5, y + (step[1] * h) / 5, z),
                );
              }
            }}
          >
            <defs>
              <clipPath id={id}>
                <rect x={compare ? divider : x} y={y} width={w} height={h} />
              </clipPath>
            </defs>
            {first && (
              <image href={pack.before} width={width} height={height} />
            )}
            {scene !== "Before" && (
              <g clipPath={"url(#" + id + ")"}>
                <image
                  href={scene === "Natural color" ? pack.optical : pack.after}
                  width={width}
                  height={height}
                />
                {water && showWater && (
                  <image href={pack.water} width={width} height={height} />
                )}
              </g>
            )}
            {roads && (
              <path
                d={pack.roads}
                fill="none"
                stroke="#fcf5df"
                strokeWidth={info.fixture ? 3 : 1.2}
                vectorEffect="non-scaling-stroke"
              />
            )}
            {pack.route && route && (
              <path
                d={pack.route}
                stroke="#ffbe52"
                strokeWidth={4}
                strokeDasharray="8 4"
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {compare && (
              <line
                x1={divider}
                x2={divider}
                y1={y}
                y2={y + h}
                stroke="white"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
          {first && <span>28 Jul 2018</span>}
          {scene !== "Before" && <span className="compare-right">{right}</span>}
        </div>
        {compare && (
          <label className="compare-range">
            Before
            <input
              type="range"
              min="0"
              max="100"
              aria-label="Comparison divider"
              value={split}
              aria-valuetext={split + "% before"}
              onChange={(e) => setSplit(Number(e.target.value))}
            />
            After
          </label>
        )}
        <p id={id + "help"}>
          Zoom to inspect. Drag or focus the map and use arrow keys to pan. Both
          scenes move together.
        </p>
      </div>
      <div className="compare-panel">
        <h2>{info.fixture ? "Synthetic radar" : "Sentinel-1 VV"}</h2>
        <p>
          Reference from 28 July and event from 21 August 2018.{" "}
          {info.fixture
            ? "Fictional training layers only."
            : "Original availability times are unknown."}
        </p>
        {info.optical && (
          <p>
            {pack.optical
              ? "Natural color is a separate Sentinel-2 scene from 29 January 2018."
              : "The optional optical scene is unavailable."}
          </p>
        )}
        <h2>Map layers</h2>
        <label>
          <input
            type="checkbox"
            checked={showWater && water}
            disabled={!showWater}
            onChange={(e) => toggleWater(e.target.checked)}
          />
          Water on event image
        </label>
        <ul>
          <li>
            <i />
            Candidate water{" "}
            <b>{((100 * info.water.candidate_pixels) / pixels).toFixed(1)}%</b>
          </li>
          <li>
            <i />
            Prior water
          </li>
          <li>
            <i />
            Missing coverage{" "}
            <b>{((100 * info.water.unknown_pixels) / pixels).toFixed(1)}%</b>
          </li>
        </ul>
        <label>
          <input
            type="checkbox"
            checked={roads}
            onChange={(e) => toggleRoads(e.target.checked)}
          />
          {info.fixture ? "Fictional roads" : "Modern OpenStreetMap roads"}
        </label>
        {pack.route && info.route && (
          <label>
            <input
              type="checkbox"
              checked={route}
              onChange={(e) => toggleRoute(e.target.checked)}
            />
            Illustrative route · {(info.route.length_m / 1000).toFixed(1)} km
          </label>
        )}
        <div className="compare-notice">
          <strong>Passability unverified</strong>
          <p>
            Imagery cannot establish access. These layers have no effect on
            dispatch.
          </p>
        </div>
        <details>
          <summary>Data and limits</summary>
          <p>
            {info.water.description} Percentages use all display pixels,
            including gaps.
          </p>
          <p>
            {info.roads.description}{" "}
            {info.roads.latest_element_timestamp &&
              "Latest element " + info.roads.latest_element_timestamp}
          </p>
          {info.water.inputs.map((record) => (
            <p key={record.product_id}>
              {record.product_id} · {record.license}
              <br />
              Available {record.available_at ?? "at an unknown time"}
            </p>
          ))}
        </details>
        <p className="compare-credit">
          {info.fixture ? (
            "Synthetic FloodWay drill · CC0"
          ) : (
            <>
              Modified Copernicus Sentinel data via Microsoft Planetary Computer
              · EC JRC/Google water history ·{" "}
              <a
                href="https://www.openstreetmap.org/copyright"
                target="_blank"
                rel="noreferrer"
              >
                © OpenStreetMap contributors
              </a>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
