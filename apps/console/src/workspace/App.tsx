import MapBoundary from "./MapBoundary";
import {
  StrictMode,
  useState,
  useEffect,
  lazy,
  Suspense,
  type FormEvent,
} from "react";
import { createRoot } from "react-dom/client";
import { api, getDistrict } from "../district";
import { clock, useDistrict, title, type Role, type Session } from "./model";
import Tour from "./Tour";
import Operations from "./Operations";
import { FleetView, Review } from "./Review";
import "./theme.css";
const Atlas = lazy(() => import("./AtlasView"));
function Brand() {
  return (
    <strong className="brand">
      <svg
        width="31"
        height="28"
        viewBox="0 0 32 28"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      >
        <path d="M2 6Q9 1 16 6T30 6M2 14Q9 9 16 14T30 14M2 22Q9 17 16 22T30 22" />
      </svg>
      FloodWay
    </strong>
  );
}
function SignIn({ enter }: { enter: (s: Session) => void }) {
  const [tour, showTour] = useState(false);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const token = String(new FormData(e.currentTarget).get("token")).trim();
    if (!token || busy) return;
    setError("");
    setBusy(true);
    try {
      const { role } = await api<{ role: Role }>(token, "me");
      if (
        ![
          "coordinator",
          "inspector",
          "authority",
          "analyst",
          "driver",
        ].includes(role)
      )
        throw Error("403");
      enter({ role, token, district: await getDistrict(token) });
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      setError(
        ["401", "403"].includes(code)
          ? "Access denied. Check your exercise token."
          : code === "404"
            ? "No district has been seeded."
            : "The district is unavailable. Check your connection and retry.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (tour) return <Tour close={() => showTour(false)} />;
  return (
    <main className="entry">
      <div className="entry-cover">
        <Brand />
        <div>
          <p className="eyebrow">Kerala &nbsp; / &nbsp; Kuttanad</p>
          <h1>
            District relief
            <br />
            operations
          </h1>
          <p>
            Coordinate water supplies, evaluate road evidence and review every
            delivery decision.
          </p>
        </div>
        <svg
          viewBox="0 0 480 195"
          className="entry-diagram"
          aria-label="Schematic exercise route"
          role="img"
        >
          <g stroke="#78c8b5" fill="none" strokeWidth="1.3">
            {Array.from({ length: 18 }, (_, i) => (
              <path
                key={i}
                opacity=".22"
                d={
                  "M-20 " +
                  (20 + i * 9) +
                  " Q140 " +
                  (180 + i * 3) +
                  " 230 " +
                  (65 + i * 6) +
                  " T500 " +
                  (15 + i * 8)
                }
              />
            ))}
          </g>
          <path
            d="M38 68H151L244 159H367L445 68"
            fill="none"
            stroke="#9af0ce"
            strokeLinejoin="round"
            strokeWidth="4"
          />
          <path
            d="M151 68H445"
            stroke="#ffd289"
            strokeDasharray="6 6"
            strokeWidth="3"
          />
          {[
            [38, 68],
            [151, 68],
            [445, 68],
          ].map(([x, y]) => (
            <circle
              key={x}
              cx={x}
              cy={y}
              r={8}
              fill="#102c35"
              stroke="#9af0ce"
              strokeWidth={4}
            />
          ))}
          <g fontSize="13" fill="white" fontWeight="600">
            <text x="4" y="43">
              West store
            </text>
            <text x="117" y="43">
              Canal fork
            </text>
            <text x="410" y="43">
              East hall
            </text>
          </g>
        </svg>
        <small>Training exercise · Simulated data</small>
      </div>
      <div className="entry-form">
        <form onSubmit={submit}>
          <p className="eyebrow">Private workspace</p>
          <h2>Open your exercise</h2>
          <p>
            Use your assigned token to access the Kuttanad district. Your role
            determines which actions are available.
          </p>
          <label>
            Access token
            <input
              name="token"
              type="password"
              required
              autoComplete="off"
              placeholder="Enter your exercise token"
            />
          </label>
          {error && (
            <p className="problem" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={busy}>
            {busy ? "Connecting…" : "Open console"}
          </button>
          <button
            type="button"
            className="link tour-link"
            onClick={() => showTour(true)}
            disabled={busy}
          >
            Explore a read-only sample →
          </button>
          <p className="subtext">
            For training only. Road and water observations cannot be used for
            navigation.
          </p>
        </form>
      </div>
    </main>
  );
}
function Workspace({ session, exit }: { session: Session; exit: () => void }) {
  const state = useDistrict(session),
    { role, d, synced } = state;
  const observer = role === "coordinator" || role === "analyst";
  const tabs = observer
    ? ["Operations", "Fleet", "Review", "Atlas"]
    : role === "driver"
      ? ["Operations"]
      : ["Operations", "Atlas"];
  const initial = () =>
    tabs.find((t) => t.toLowerCase() === location.hash.slice(1)) ??
    "Operations";
  const [tab, setTab] = useState(initial),
    [now, tick] = useState(Date.now());
  const [request, select] = useState(
    d.requests.find((r) => d.deliveries[r.id]?.state === "held")?.id ??
      d.requests[0]?.id ??
      "",
  );
  const [truck, assign] = useState(""),
    [edge, inspect] = useState("");
  useEffect(() => {
    const change = () => setTab(initial());
    window.addEventListener("hashchange", change);
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => {
      window.removeEventListener("hashchange", change);
      clearInterval(timer);
    };
  }, []);
  function go(name: string) {
    location.hash = name.toLowerCase();
    setTab(name);
  }
  function choose(id: string) {
    select(id);
    assign("");
    inspect("");
    go("Operations");
  }
  const elapsed = Math.max(0, Math.floor((now - synced) / 1000));
  return (
    <div className="shell">
      <header className="top">
        <Brand />
        <nav aria-label="Console views">
          {tabs.map((view) => (
            <button
              key={view}
              aria-current={tab === view ? "page" : undefined}
              onClick={() => go(view)}
            >
              {view}
            </button>
          ))}
        </nav>
        <span className="training">Training exercise</span>
        <span className="username">{title(role)}</span>
        <button
          className="signout"
          disabled={state.busy}
          onClick={() => {
            if (
              !state.pending ||
              window.confirm(
                "This operation has an uncertain outcome. Signing out will remove its retry key. Continue?",
              )
            )
              exit();
          }}
        >
          Sign out
        </button>
      </header>
      <div className="strip">
        <strong>Kuttanad</strong>
        <time title={new Date(d.clock).toUTCString()} dateTime={d.clock}>
          {clock(d.clock)}
        </time>
        <span className="revision">Rev {d.version}</span>
        <span className="sync">
          <i className={state.stale ? "stale" : ""} />
          {state.stale ? "Sync paused" : "Last sync " + elapsed + "s ago"}
        </span>
        <button
          onClick={() => state.refresh(true)}
          disabled={state.busy}
          aria-label="Refresh district"
          title="Refresh district"
        >
          ↻ <span>Refresh</span>
        </button>
      </div>
      {state.pending ? (
        <div className="feedback warn" role="alert">
          Outcome unknown for {String(state.pending.body.action ?? "screening")}{" "}
          at revision {state.pending.version}. Retry the original operation to
          confirm.
          <button onClick={state.retry} disabled={state.busy}>
            Retry original
          </button>
        </div>
      ) : state.stale ? (
        <div className="feedback warn" role="alert">
          {state.failure ||
            "Viewing a saved snapshot. Actions are paused. Refresh to reconnect."}
        </div>
      ) : state.failure || state.notice ? (
        <div
          className={"feedback " + (state.failure ? "warn" : "")}
          role={state.failure ? "alert" : "status"}
        >
          {state.failure || state.notice}
          <button aria-label="Dismiss message" onClick={state.clear}>
            Dismiss
          </button>
        </div>
      ) : null}
      <main className="viewport">
        {tab === "Operations" && (
          <Operations
            {...{ state, request, choose, truck, assign, edge, inspect }}
          />
        )}
        {tab === "Fleet" && <FleetView state={state} choose={choose} />}
        {tab === "Review" && <Review state={state} />}
        {tab === "Atlas" && (
          <div className="atlas-frame">
            <MapBoundary
              fallback={
                <div className="empty" role="alert">
                  Atlas unavailable. Reopen this view to retry or return to
                  Operations.
                </div>
              }
            >
              <Suspense fallback={<p>Opening atlas…</p>}>
                <Atlas token={session.token} />
              </Suspense>
            </MapBoundary>
          </div>
        )}
      </main>
    </div>
  );
}
function App() {
  const [session, enter] = useState<Session>();
  return session ? (
    <Workspace
      session={session}
      exit={() => {
        history.replaceState(null, "", location.pathname);
        enter(undefined);
      }}
    />
  ) : (
    <SignIn enter={enter} />
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
