import { useEffect, useState, memo } from "react";
import { stages } from "./stages";

const paths = {
  arrow: "M4 12h16m-6-6 6 6-6 6",
  right: "M6 18 18 6M6 6h12v12",
  play: "M7 4v16l13-8z",
  close: "m6 6 12 12M6 18 18 6",
  pin: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Zm-5 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  map: "m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2V5Zm6-2v16m6-14v16",
  truck:
    "M2 17V5h13v12H8m-6 0h2m11-9h4l3 5v4h-2m-5 0h1m-8 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm12 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  water: "M19 14c0-4-7-12-7-12S5 10 5 14a7 7 0 0 0 14 0ZM9 14q0 3 3 3",
  kit: "m3 7 9-5 9 5v10l-9 5-9-5V7Zm0 0 9 5 9-5m-9 5v10M8 5l9 5v4",
  layers: "m2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5",
  shield: "M12 2 3 6v6c0 5 9 10 9 10s9-5 9-10V6L12 2Zm-4 9 3 3 5-5",
  route:
    "M8 18h10a4 4 0 1 0 0-8H7a3 3 0 1 1 0-6h9M8 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm14-14a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2",
  warning: "M12 3 1.8 21h20.4L12 3Zm0 6v5m0 3v.5",
};
export function Icon({
  name,
  size = 18,
}: {
  name: keyof typeof paths;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

// Decorative parcels, channels and lanes for the fictional tour. No tiles or
// exercise records are requested. The authenticated map uses district geometry.
const districts = [
  [-10, 25, -14, 9, 13],
  [175, 108, 18, 10, 11],
  [286, -11, -24, 13, 9],
  [410, 148, 10, 9, 15],
  [589, 27, -21, 10, 18],
  [665, 255, 31, 14, 9],
  [85, 240, 12, 8, 16],
  [298, 340, -24, 12, 8],
  [560, 385, 11, 10, 12],
];
const Cartography = memo(function Cartography() {
  return (
    <g aria-hidden="true">
      <rect width="880" height="450" fill="#1b2d3c" />
      <path
        d="M0 70 140 130 192 70 370 141 345 311 319 392 0 405ZM529 0 730 30 792 142 703 244 634 170 522 85Z"
        fill="#213d41"
        opacity=".55"
      />
      <g stroke="#7595a6" opacity=".21" fill="none">
        {districts.map(([x, y, a, w, h], n) => (
          <g
            key={n}
            transform={"translate(" + x + " " + y + ") rotate(" + a + ")"}
          >
            {Array.from({ length: 17 }, (_, i) => (
              <path
                key={i}
                d={
                  "M" +
                  i * w +
                  " 0v" +
                  h * (9 + ((i * 7 + n) % 5)) +
                  "M0 " +
                  h * i +
                  "h" +
                  w * (11 + ((i * 5 + n) % 7))
                }
                strokeWidth={i % 5 === 0 ? 1.4 : 0.55}
              />
            ))}
          </g>
        ))}
      </g>
      <g fill="none" stroke="#496171" strokeWidth="1.45">
        <path d="M-12 70 81 108 126 88 228 97 322 53 388 74 502 35 611 92 763 46 916 90M-25 394 96 324 222 329 292 317 371 391 485 406 557 373 628 390 742 336 915 320M51-12 80 89 113 174 98 214 137 298 115 378 65 464M310-27 277 33 292 98 237 191 263 251 290 316 245 441M610-10 583 52 607 83 598 144 671 192 716 271 796 301 866 338M543 455 519 367 597 239 631 204 729 223 793 204 880 254" />
        <path d="M-48 191 48 142 96 164 181 141 235 169 344 112 461 137 582 111 690 162 767 119 875 150M-12 277 119 235 230 291 320 258 406 313 586 339 666 274 793 299 914 290M193-30 212 65 175 109 217 169 185 255 245 355 211 487M496-31 518 119 497 217 563 272 532 331 605 446" />
      </g>
      <g stroke="#0a1a2b" fill="none" strokeLinecap="round">
        <path
          d="M100 -58C213 80 62 74 35 209S105 367-45 424"
          strokeWidth="49"
        />
        <path
          d="M373 -38C392 89 553 24 513 128S311 201 395 314 481 410 430 476"
          strokeWidth="38"
        />
        <path
          d="M498 127C609 70 660 250 725 159S814 53 903 57"
          strokeWidth="16"
        />
        <path
          d="M30 257C147 372 189 259 326 354S601 316 749 379 889 424 907 413M396 306Q426 261 601 272T894 194"
          strokeWidth="9"
        />
      </g>
      <g fill="#7898ac" fontSize="11" fontWeight="500" letterSpacing="2.6">
        <text x="120" y="57">
          NORTH BANK
        </text>
        <text x="164" y="361">
          SOUTH ISLAND
        </text>
        <text x="550" y="427">
          LAKE ISLAND
        </text>
        <text x="694" y="105">
          EAST BANK
        </text>
      </g>
    </g>
  );
});
const depot = "M107 196L172 187 206 208 259 191 ";
const original = "L318 185 350 205 436 185 504 194 590 167 661 184 718 166";
const alternate =
  "L289 245 348 260 382 294 477 307 553 274 593 291 672 260 700 218 718 166";
const clinic = "L284 145 327 131 376 82";
const sites = [
  ["East hall", 80, 718, 166],
  ["North clinic", 43, 376, 82],
  ["North hall", 22, 617, 44],
] as const;
export default function Scenario({
  tour,
  onTour,
  authenticatedEntry,
}: {
  tour: boolean;
  authenticatedEntry: boolean;
  onTour: (start: boolean) => void;
}) {
  const [step, setStep] = useState(tour ? 0 : 2),
    [site, setSite] = useState(0),
    [zoom, setZoom] = useState(1),
    [layers, toggle] = useState(true);
  useEffect(() => {
    setStep(tour ? 0 : 2);
    if (tour) setSite(0);
    setZoom(1);
  }, [tour]);
  const stage = stages[step],
    warning = step >= 2;
  const [name, kits, x, y] = sites[site];
  const path =
    site === 2
      ? ""
      : depot + (site === 1 ? clinic : warning ? alternate : original);
  const status =
    site === 2
      ? "Boundary uncertain"
      : site === 1
        ? "Stock check"
        : stage.badge;
  const minutes = site === 2 ? null : site === 1 ? 14 : warning ? 34 : 18;
  const move = (n: number) => {
    setStep(n);
    setSite(0);
    setZoom(1);
  };
  function start() {
    move(0);
    onTour(true);
  }
  function stop() {
    move(2);
    onTour(false);
  }
  return (
    <article className="scenario" aria-label="Interactive sample delivery map">
      <div className="scene-head">
        <span className="scene-symbol">
          <Icon name="map" size={19} />
        </span>
        <strong>Operations</strong>
        <span className="scene-rule" />
        <span className="scene-place">
          <Icon name="pin" size={15} /> Kuttanad, Kerala
        </span>
        <span className="sim">
          <i /> Training exercise
        </span>
        <span className="scene-clock">
          <Icon name="clock" size={15} />
          {step < 2 ? "13:30" : "14:30"} IST
        </span>
      </div>
      <div className="scene-body">
        <section className="scene-queue">
          <div className="scene-heading">
            Delivery queue <span>03</span>
          </div>
          {sites.map(([label, amount], i) => (
            <button
              type="button"
              className="delivery-choice"
              aria-pressed={site === i}
              key={label}
              onClick={() => {
                if (tour && i !== 0) onTour(false);
                setSite(i);
                setZoom(1);
              }}
            >
              <span className={"priority p" + i}>P{i + 1}</span>
              <span>
                <b>{label}</b>
                <small>{amount} water kits</small>
              </span>
              <span className={"state-dot s" + i} aria-hidden="true" />
            </button>
          ))}
          <div className="scene-stock">
            <Icon name="kit" />
            <strong>{stage.recorded - stage.reserved}</strong> kits free
          </div>
        </section>
        <div className="scene-map">
          <svg
            className="scene-svg"
            viewBox="0 0 880 450"
            preserveAspectRatio="xMidYMid slice"
            role="img"
            aria-label={
              name +
              " · " +
              (minutes
                ? minutes + " minute training route"
                : "No verified route")
            }
          >
            <g
              style={{
                transform: "scale(" + zoom + ")",
                transformOrigin: x + "px " + y + "px",
                transition: "transform 400ms ease",
              }}
            >
              <Cartography />
              {layers && warning && (
                <g>
                  <path
                    d="M489 130 526 107 598 128 630 163 598 218 545 241 504 205 464 195Z"
                    fill="#209acf"
                    fillOpacity=".22"
                    stroke="#4bb9f4"
                    strokeOpacity=".7"
                    strokeDasharray="4 5"
                  />
                </g>
              )}
              <g fill="none" strokeLinecap="round" strokeLinejoin="round">
                <path d={depot + alternate} stroke="#557a91" strokeWidth="3" />
                <path d={depot + clinic} stroke="#6c8492" strokeWidth="2.5" />
                <path
                  d="M376 82 435 70 505 81 565 44 617 44"
                  stroke="#a4acb5"
                  strokeWidth="2.5"
                  strokeDasharray="3 6"
                />
                <path
                  d={depot + original}
                  stroke={warning ? "#ffad64" : "#6b8290"}
                  strokeDasharray={warning ? "5 7" : ""}
                  strokeWidth="3"
                />
                {path && (
                  <g key={path}>
                    <path
                      d={path}
                      stroke="#388fff"
                      strokeWidth="15"
                      opacity=".19"
                    />
                    <path
                      d={path}
                      stroke="#56b9ff"
                      strokeWidth="4.5"
                      pathLength="1"
                      className="draw-route"
                    />
                    <path
                      d={path}
                      stroke="#e7fbff"
                      strokeWidth="3"
                      strokeDasharray="8 400"
                      className="flow-route"
                    />
                  </g>
                )}
              </g>
              {warning && (
                <g transform="translate(560 176)">
                  <circle r="25" fill="#ffaa50" opacity=".19" />
                  <circle
                    r="13"
                    fill="#fba351"
                    stroke="#ffd4ab"
                    strokeWidth="2"
                  />
                  <text
                    y="6"
                    textAnchor="middle"
                    fill="#281702"
                    fontSize="18"
                    fontWeight="700"
                  >
                    !
                  </text>
                </g>
              )}
              {[
                [107, 196, "West store"],
                [259, 191, "Canal fork"],
                ...sites.map(([label, , a, b]) => [a, b, label]),
              ].map(([px, py, label]) => (
                <g key={label} transform={"translate(" + px + " " + py + ")"}>
                  <circle
                    r={label === name ? 21 : 13}
                    fill={label === name ? "#56b9ff" : "#8db9e2"}
                    opacity=".25"
                  />
                  <circle
                    r={label === name ? 9 : 6}
                    fill={label === name ? "#58b5ff" : "#102336"}
                    stroke="#effaff"
                    strokeWidth="2.5"
                  />
                  <text
                    y={label === "North hall" ? 29 : -23}
                    fontSize="15"
                    textAnchor="middle"
                    fill="white"
                    stroke="#162536"
                    paintOrder="stroke"
                    strokeWidth="4"
                    fontWeight="550"
                  >
                    {label}
                  </text>
                </g>
              ))}
            </g>
          </svg>
          <div className="scene-controls">
            <button
              disabled={!warning}
              aria-label="Toggle water layer"
              title="Water layer"
              aria-pressed={layers}
              onClick={() => toggle(!layers)}
            >
              <Icon name="layers" />
            </button>
            <button
              aria-label="Zoom in"
              disabled={zoom >= 1.75}
              onClick={() => setZoom((z) => z + 0.25)}
            >
              <Icon name="plus" />
            </button>
            <button
              aria-label="Zoom out"
              disabled={zoom <= 1}
              onClick={() => setZoom((z) => z - 0.25)}
            >
              <Icon name="minus" />
            </button>
          </div>
          <div key={name + step} className="scene-info">
            <div className="row">
              <b>{name}</b>
              <span className={site === 0 && step === 2 ? "hold" : ""}>
                {status}
              </span>
            </div>
            <p>
              {site === 2
                ? "No verified route"
                : site === 1
                  ? stage.recorded - stage.reserved < kits
                    ? "3 more kits needed"
                    : "From West store"
                  : step === 2
                    ? "Short road under review"
                    : step === 4
                      ? "Receipt confirmed"
                      : "Truck 1 · West store"}
            </p>
            <div className="row">
              <span>
                <Icon name="water" size={15} />
                {kits} kits
              </span>
              <span>
                <Icon name="route" size={16} />
                {minutes ? minutes + " min" : "Blocked"}
              </span>
            </div>
          </div>
        </div>
      </div>
      {tour ? (
        <div className="scene-tour" aria-live="polite">
          <div key={step}>
            <small>
              Step {step + 1} of 5 · East hall · Revision {stage.rev}
            </small>
            <h2>{stage.title}</h2>
            <p>{stage.body}</p>
          </div>
          <div className="tour-buttons">
            <button disabled={!step} onClick={() => move(step - 1)}>
              Previous
            </button>
            <button
              className="scene-next"
              onClick={() => (step === 4 ? stop() : move(step + 1))}
            >
              {step === 4
                ? authenticatedEntry
                  ? "Return to sign in"
                  : "Finish tour"
                : "Next step"}
              <Icon name="arrow" size={16} />
            </button>
            {step !== 4 && (
              <button aria-label="Exit tour" onClick={stop}>
                <Icon name="close" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="scene-foot">
          <span>Simulated network · For training only</span>
          <button onClick={start}>
            <Icon name="play" size={14} /> Start guided tour
          </button>
        </div>
      )}
    </article>
  );
}
