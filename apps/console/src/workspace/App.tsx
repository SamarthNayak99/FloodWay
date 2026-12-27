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
import Brand from "./Brand";
import Home from "./Home";
import Operations from "./Operations";
import { FleetView, Review } from "./Review";
import "./theme.css";
const Atlas = lazy(() => import("./AtlasView"));
function SignIn({ enter }: { enter: (s: Session) => void }) {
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
  return (
    <Home>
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
        <p className="subtext">
          For training only. Road and water observations cannot be used for
          navigation.
        </p>
      </form>
    </Home>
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
