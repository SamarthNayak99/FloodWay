import { useState } from "react";

const stages = [
  {
    rev: 1,
    title: "Compare the approaches",
    badge: "Requested",
    recorded: 120,
    reserved: 0,
    body: "East hall needs 80 water kits. Truck 1 can carry 100. Truck 2 can carry only 60. The 18-minute route crosses East ramp.",
  },
  {
    rev: 3,
    title: "Reserve 80 kits",
    badge: "Approved",
    recorded: 120,
    reserved: 80,
    body: "Approval reserves the load for Truck 1. North clinic needs 43 kits, three more than the free stock.",
  },
  {
    rev: 5,
    title: "Hold the delivery",
    badge: "Held",
    recorded: 120,
    reserved: 80,
    body: "An analyst imports a candidate water signal on the short road. The truck must wait. The load stays reserved while the coordinator checks alternatives.",
  },
  {
    rev: 7,
    title: "Approve the detour",
    badge: "Approved",
    recorded: 120,
    reserved: 80,
    body: "The verified detour from West store takes 34 minutes. After approval the driver can confirm departure online and report arrival at East hall.",
  },
  {
    rev: 10,
    title: "Confirm the receipt",
    badge: "Received",
    recorded: 40,
    reserved: 0,
    body: "The server confirms 80 kits received. Retrying the same receipt after a lost connection leaves one record and 40 kits in stock.",
  },
];
export default function Tour({ close }: { close: () => void }) {
  const [index, select] = useState(0);
  const step = stages[index];
  const short = index < 2 ? "#195ac5" : "#9f5700",
    detour = index >= 3 ? "#195ac5" : "#147566";
  return (
    <div className="tour">
      <header className="top">
        <strong className="brand">FloodWay</strong>
        <span className="training">Read-only training sample</span>
        <button className="signout" onClick={close}>
          Exit tour
        </button>
      </header>
      <main className="reports">
        <div className="report-heading">
          <div>
            <p className="eyebrow">Kuttanad · Simulated delivery</p>
            <h1>West store to East hall</h1>
          </div>
          <p>80 water kits · Priority 1</p>
        </div>
        <div className="report-grid">
          <div className="sheet tour-map">
            <svg
              viewBox="0 0 380 210"
              role="img"
              aria-label={
                index < 2
                  ? "18-minute path via East ramp"
                  : index === 2
                    ? "East ramp under review, detour available"
                    : "34-minute route via the detour"
              }
            >
              <path
                d="M26 55H125L202 155H303L349 55"
                stroke={detour}
                fill="none"
                strokeWidth={index >= 3 ? 5 : 3}
              />
              <path d="M26 55H125" stroke="#195ac5" strokeWidth="5" />
              <path
                d="M125 55H349"
                fill="none"
                stroke={short}
                strokeWidth="5"
                strokeDasharray={index < 2 ? "" : "6 5"}
              />
              {[26, 125, 228, 349].map((x) => (
                <circle
                  key={x}
                  cx={x}
                  cy="55"
                  r="7"
                  stroke="white"
                  strokeWidth={2}
                  fill="#102c35"
                />
              ))}
              <g fill="#102c35" fontSize="12" fontWeight="600">
                <text x="0" y="30">
                  West store
                </text>
                <text x="93" y="30">
                  Canal fork
                </text>
                <text x="197" y="30">
                  East ramp
                </text>
                <text x="319" y="30">
                  East hall
                </text>
                <text x="230" y="84" fill={short}>
                  {index < 2 ? "18 min · Short" : "Under review"}
                </text>
                <text x="205" y="183" fill={detour}>
                  34 min · Detour
                </text>
              </g>
            </svg>
            <dl className="stock">
              <div>
                <dt>Recorded</dt>
                <dd>{step.recorded}</dd>
              </div>
              <div>
                <dt>Reserved</dt>
                <dd>{step.reserved}</dd>
              </div>
              <div>
                <dt>Free kits</dt>
                <dd>{step.recorded - step.reserved}</dd>
              </div>
            </dl>
          </div>
          <section className="sheet" aria-live="polite">
            <div className="row">
              <p className="eyebrow">
                Step {index + 1} of {stages.length} · Rev {step.rev}
              </p>
              <span className={"badge " + step.badge.toLowerCase()}>
                {step.badge}
              </span>
            </div>
            <h2>{step.title}</h2>
            <p>{step.body}</p>
            <div className="row">
              <button
                className="secondary"
                disabled={!index}
                onClick={() => select(index - 1)}
              >
                Previous
              </button>
              <button
                className="primary"
                onClick={() =>
                  index === stages.length - 1 ? close() : select(index + 1)
                }
              >
                {index === stages.length - 1
                  ? "Return to sign in"
                  : "Next step"}
              </button>
            </div>
          </section>
        </div>
        <p>
          Fictional roads and observations. This sample runs independently of
          any active exercise.
        </p>
      </main>
    </div>
  );
}
