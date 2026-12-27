import { useState, useEffect, useRef, useCallback } from "react";
import {
  api,
  getDistrict,
  RequestError,
  type District,
  type Route,
} from "../district";
export type Role =
  "coordinator" | "analyst" | "inspector" | "authority" | "driver";
export type Session = { token: string; role: Role; district: District };
export type Edge = District["edges"][number];
export type Access = {
  version: number;
  paths: Record<string, number[][]>;
  access: Record<string, { people: number }>;
  inspections: { edge: string; reason: string; people: number }[];
  layer: {
    source: string;
    captured_at: string;
    available_at: string;
    cells: {
      geometry: { type: "Polygon"; coordinates: number[][][] };
      class: number;
    }[];
    signals: { edge: string; reason: string; warning: boolean }[];
  } | null;
};
export type Options = {
  version: number;
  routes: Route[];
  unresolved: string[];
  selected?: Route | null;
  exclusions?: Record<string, string>;
};
export type Fleet = {
  version: number;
  status: string;
  unmet_urgent_kits: number;
  travel_minutes: number;
  runtime_ms: number;
  assignments: {
    request_id: string;
    truck_id: string;
    kits: number;
    minutes: number;
    edges: string[];
  }[];
  unallocated: Record<string, { kits: number; reason: string }>;
};
export type Audit = {
  version: number;
  actor: string;
  reason: string;
  before_state: { holds?: string[] };
  after_state: {
    holds?: string[];
    request?: string;
    edge?: string;
    state?: string;
    clock?: string;
  };
};
export type Events = {
  version: number;
  events: {
    version: number;
    reason: string;
    new_holds: string[];
    clock: string | null;
  }[];
  through?: number;
  next_after?: number | null;
};
async function eventPages(token: string, start: number, signal: AbortSignal) {
  const events: Events["events"] = [];
  let after = start,
    through: number | undefined;
  for (;;) {
    const path =
      "events?after=" +
      after +
      "&limit=100" +
      (through === undefined ? "" : "&through=" + through);
    const page = await api<Events>(token, path, undefined, signal);
    through ??= page.through ?? page.version;
    if (
      !Number.isSafeInteger(through) ||
      page.version < after ||
      page.version > through ||
      (page.through ?? through) !== through
    )
      throw Error("Invalid event window");
    events.push(...page.events);
    if (page.next_after == null) {
      if (page.version !== through) throw Error("Incomplete event window");
      return { events, version: page.version };
    }
    if (
      page.next_after <= after ||
      page.next_after !== page.version ||
      page.next_after >= through
    )
      throw Error("Invalid event cursor");
    after = page.next_after;
  }
}
export type Command = Record<string, unknown>;
export const title = (s: string) =>
  s.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase());
export const place = (d: District, id?: string | null) =>
  d.locations.find((l) => l.id === id)?.name ?? id ?? "Unknown";
export const road = (d: District, e: Edge) =>
  place(d, e.source) + " → " + place(d, e.target);
export const roadState = (d: District, e: Edge) =>
  d.statuses[e.id] === "closed"
    ? "closed"
    : e.boundary
      ? "unknown"
      : (d.statuses[e.id] ?? "unknown");
export function clock(value: string, full = true) {
  return (
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      ...(full ? { day: "numeric", month: "short", year: "numeric" } : {}),
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(new Date(value)) + " IST"
  );
}
export function stock(d: District) {
  const recorded = d.inventory.water_kits;
  const reserved = Object.values(d.reservations).reduce(
    (n, t) => n + t.kits,
    0,
  );
  return {
    recorded,
    reserved,
    free: recorded === undefined ? undefined : recorded - reserved,
  };
}
export function useRead<T>(
  token: string,
  path: string | null,
  version: number,
  epoch = 0,
) {
  const [state, set] = useState<{ id: string; data?: T; error?: string }>();
  const id = JSON.stringify([path, version, epoch]);
  useEffect(() => {
    if (!path) return;
    const c = new AbortController();
    api<T>(token, path, undefined, c.signal)
      .then((data) => {
        if (c.signal.aborted) return;
        if (
          data &&
          typeof data === "object" &&
          "version" in data &&
          data.version !== version
        ) {
          set({ id, error: "Revision changed. Refresh the district." });
          return;
        }
        set({ id, data });
      })
      .catch((e) => {
        if (!c.signal.aborted)
          set({
            id,
            error:
              e?.status === 403
                ? "Access restricted."
                : "Data unavailable. Refresh to retry.",
          });
      });
    return () => c.abort();
  }, [token, path, id, version]);
  return state?.id === id ? state : { id };
}
const explanations: Record<string, string> = {
  stale_revision: "The district changed. Review the updated delivery.",
  operation_conflict:
    "This operation was already recorded with different details.",
  route_changed: "Route eligibility changed. Recheck the road evidence.",
  truck_unavailable:
    "This truck is unavailable. Check reservations and capacity.",
  insufficient_stock: "There are too few free kits.",
  no_reservation: "The reservation has changed.",
  evidence_unavailable:
    "This evidence is unavailable at the current exercise time.",
  invalid_state: "This action no longer applies to the selected record.",
};
type Intent = { path: string; body: Command; version: number };
export function useDistrict(session: Session) {
  const { token, role } = session;
  const [d, setDistrict] = useState(session.district),
    latest = useRef(d);
  const [notice, tell] = useState(""),
    [failure, warn] = useState(""),
    [stale, flag] = useState(false);
  const [pending, keep] = useState<Intent>(),
    [busy, setBusy] = useState(false),
    [epoch, reload] = useState(0);
  const [synced, setTime] = useState(Date.now());
  const delay = useRef(5000),
    writing = useRef(false),
    reading = useRef(0),
    stop = useRef(new AbortController());
  const accept = useCallback((next: District) => {
    if (next.version < latest.current.version) return;
    if (next.version > latest.current.version) {
      latest.current = next;
      setDistrict(next);
    }
    delay.current = 5000;
    setTime(Date.now());
    flag(false);
  }, []);
  const refresh = useCallback(
    async (manual = false) => {
      const ticket = ++reading.current;
      const start = latest.current.version;
      try {
        let events: Events | undefined;
        if (!manual && ["coordinator", "analyst", "driver"].includes(role)) {
          try {
            events = await eventPages(token, start, stop.current.signal);
          } catch (e) {
            if (!(e instanceof RequestError && e.status === 409)) throw e;
          }
          if (ticket !== reading.current) return;
          if (events?.version === start) {
            delay.current = 5000;
            setTime(Date.now());
            flag(false);
            return;
          }
          flag(true);
        }
        const next = await getDistrict(token, undefined, stop.current.signal);
        if (ticket !== reading.current) return;
        if (next.version < start) {
          flag(true);
          warn("Exercise reset. Sign out and reconnect.");
          return;
        }
        const previous = latest.current;
        accept(next);
        if (manual) reload((n) => n + 1);
        const ids = new Set(events?.events.flatMap((e) => e.new_holds) ?? []);
        const held = next.requests.filter(
          (r) =>
            next.deliveries[r.id]?.state === "held" &&
            (ids.has(r.id) || previous.deliveries[r.id]?.state !== "held"),
        );
        if (held.length)
          tell(
            "New hold · " +
              held.map((r) => place(next, r.destination)).join(", "),
          );
        else if (next.version !== start) tell("");
      } catch (error) {
        if (ticket === reading.current) {
          if (
            error instanceof RequestError &&
            [401, 403].includes(error.status)
          )
            warn("Access expired. Sign out and reopen the exercise.");
          delay.current = Math.min(30000, delay.current * 2);
          flag(true);
        }
      }
    },
    [token, role, accept],
  );
  useEffect(() => {
    const ctrl = (stop.current = new AbortController());
    let timer: ReturnType<typeof setTimeout>;
    let refreshing = false;
    async function loop() {
      if (refreshing) return;
      refreshing = true;
      clearTimeout(timer);
      if (!document.hidden && !writing.current) {
        await refresh();
      }
      refreshing = false;
      if (!ctrl.signal.aborted)
        timer = setTimeout(loop, delay.current + Math.random() * 500);
    }
    const visibility = () => {
      if (!document.hidden) void loop();
    };
    timer = setTimeout(loop, 5000);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
      reading.current++;
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [refresh]);
  async function commit(action: Command, path = "actions", retry?: Intent) {
    if (writing.current || (!retry && (pending || stale))) return;
    writing.current = true;
    setBusy(true);
    reading.current++;
    const intent = retry ?? {
      path,
      body: { ...action, version: d.version, key: crypto.randomUUID() },
      version: d.version,
    };
    warn("");
    tell("");
    try {
      const next = await getDistrict(
        token,
        intent.body,
        stop.current.signal,
        intent.path,
      );
      accept(next);
      keep(undefined);
      tell("Confirmed · revision " + next.version);
      return next;
    } catch (e) {
      if (stop.current.signal.aborted) return;
      if (
        e instanceof RequestError &&
        [401, 403, 404, 409, 422].includes(e.status)
      ) {
        keep(undefined);
        warn(
          explanations[e.reason ?? ""] ??
            (e.status === 409
              ? "Action rejected. Review current stock, route and vehicle."
              : e.status === 422
                ? "Invalid entry. Check the details and try again."
                : "Access denied or assignment changed."),
        );
        await refresh(true);
      } else {
        keep(intent);
        flag(true);
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return {
    d,
    role,
    token,
    epoch,
    refresh,
    notice,
    failure,
    pending,
    synced,
    busy,
    stale,
    locked: !!pending || busy || stale,
    commit,
    retry: () => pending && commit({}, pending.path, pending),
    clear: () => {
      warn("");
      tell("");
    },
  };
}
export type DeskState = ReturnType<typeof useDistrict>;
