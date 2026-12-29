export interface Store {
  runSync(sql: string, ...args: (string | number)[]): unknown;
  getAllSync<T>(sql: string, ...args: (string | number)[]): T[];
}
export type Trip = {
  state: string;
  truck_id: string;
  location: string;
  remaining: string[];
};
export type District = {
  simulated: true;
  version: number;
  clock: string;
  requests: { id: string; destination: string; kits: number }[];
  deliveries: Record<string, Trip>;
  locations?: { id: string; name: string }[];
  edges: { id: string; source?: string; target: string }[];
  vehicles: { id: string }[];
};
export type WarningForm = { edge: string; reason: string; capturedAt: string };

export function place(d: District, id: string) {
  return d.locations?.find((location) => location.id === id)?.name ?? id;
}

export function roadMatches(d: District, text: string) {
  const query = text.trim().toLowerCase();
  if (!query) return [];
  return d.edges
    .filter((edge) =>
      [
        edge.id,
        edge.source && place(d, edge.source),
        place(d, edge.target),
      ].some((field) => field?.toLowerCase().includes(query)),
    )
    .slice(0, 5);
}

export function tripCards(d: District) {
  const priority = ["held", "dispatched", "approved"];
  const rank = (id: string) => {
    const index = priority.indexOf(d.deliveries[id].state);
    return index < 0 ? priority.length : index;
  };
  return [...d.requests]
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map((request) => {
      const trip = d.deliveries[request.id];
      const next = d.edges.find((e) => e.id === trip.remaining[0])?.target;
      const arrived =
        trip.location === request.destination && trip.remaining.length === 0;
      return { request, trip, next, arrived };
    });
}

type Command =
  | { action: "receipt"; request_id: string; kits: number }
  | {
      action: "report";
      edge_id: string;
      reason: string;
      warning: true;
      captured_at: string;
      coordinate?: { lon: number; lat: number };
    };
export type Draft = Command & { key: string; version: number };
export type Entry = {
  draft: Draft;
  status: "conflict" | "pending";
  cause?: "changed" | "invalid" | "restore";
};

type SyncResult = { sent: number; rejected: number };

export function canRequeue(entry: Entry, current: District) {
  const { draft, cause } = entry;
  if (
    entry.status !== "conflict" ||
    cause !== "changed" ||
    draft.version >= current.version
  )
    return false;
  if (draft.action === "report") {
    return (
      current.edges.some((e) => e.id === draft.edge_id) &&
      Date.parse(draft.captured_at) <= Date.parse(current.clock)
    );
  }
  const trip = current.deliveries[draft.request_id];
  const request = current.requests.find((r) => r.id === draft.request_id);
  return (
    !!request &&
    trip?.state === "dispatched" &&
    trip.location === request.destination &&
    trip.remaining.length === 0 &&
    draft.kits > 0 &&
    draft.kits <= request.kits
  );
}

export async function retryGateway(
  send: () => Promise<number>,
  wait = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
) {
  for (const delay of [500, 1500]) {
    const status = await send();
    if (![502, 503, 504].includes(status)) return status;
    await wait(delay);
  }
  return send();
}

export function assignments(d: District) {
  if (d.simulated !== true || d.vehicles.length !== 1)
    throw Error("Expected a driver exercise");
  const requests = d.requests.filter(
    (r) => d.deliveries[r.id]?.truck_id === d.vehicles[0].id,
  );
  return {
    simulated: d.simulated,
    version: d.version,
    clock: d.clock,
    vehicles: d.vehicles,
    locations: d.locations?.map(({ id, name }) => ({ id, name })),
    edges: d.edges,
    requests,
    deliveries: Object.fromEntries(
      requests.map((r) => [r.id, d.deliveries[r.id]]),
    ),
  };
}

const uploads = new WeakMap<Store, Map<string, Promise<SyncResult>>>();

export function outbox(db: Store, owner: string) {
  const active = uploads.get(db) ?? new Map<string, Promise<SyncResult>>();
  uploads.set(db, active);
  db.runSync(
    "CREATE TABLE IF NOT EXISTS cache(owner TEXT PRIMARY KEY,data TEXT NOT NULL)",
  );
  db.runSync(
    "CREATE TABLE IF NOT EXISTS queue(owner TEXT, id TEXT, data TEXT NOT NULL,status TEXT NOT NULL, PRIMARY KEY(owner,id))",
  );
  db.runSync(
    "CREATE TABLE IF NOT EXISTS warning_form(owner TEXT PRIMARY KEY,data TEXT NOT NULL)",
  );
  function warning(): WarningForm | undefined {
    const row = db.getAllSync<{ data: string }>(
      "SELECT data FROM warning_form WHERE owner=?",
      owner,
    )[0];
    return row && JSON.parse(row.data);
  }
  function saveWarning(form?: WarningForm) {
    if (!form || (!form.edge && !form.reason)) {
      db.runSync("DELETE FROM warning_form WHERE owner=?", owner);
      return;
    }
    db.runSync(
      "INSERT OR REPLACE INTO warning_form VALUES (?,?)",
      owner,
      JSON.stringify(form),
    );
  }
  function queueWarning(draft: Draft & { action: "report" }) {
    db.runSync("SAVEPOINT submit_warning");
    try {
      const form = warning();
      if (
        !form ||
        form.edge.trim() !== draft.edge_id ||
        form.reason.trim() !== draft.reason ||
        form.capturedAt !== draft.captured_at
      ) {
        throw Error("Warning changed. Review the saved form.");
      }
      enqueue(draft);
      saveWarning();
      db.runSync("RELEASE submit_warning");
    } catch (error) {
      db.runSync("ROLLBACK TO submit_warning");
      db.runSync("RELEASE submit_warning");
      throw error;
    }
  }
  function pending(): Entry[] {
    return db
      .getAllSync<{ data: string; status: string }>(
        "SELECT data,status FROM queue WHERE owner=? ORDER BY rowid",
        owner,
      )
      .map(({ data, status }) => ({
        draft: JSON.parse(data),
        status: status === "pending" ? "pending" : "conflict",
        ...(status === "stale" && { cause: "changed" as const }),
        ...(status === "invalid" && { cause: "invalid" as const }),
        ...(status === "restore" && { cause: "restore" as const }),
      }));
  }
  function save(d: District) {
    if (!Number.isSafeInteger(d.version) || d.version < 1)
      throw Error("Invalid assignment revision");
    const current = assignments(d);
    db.runSync(
      `INSERT INTO cache(owner,data) VALUES (?,?)
       ON CONFLICT(owner) DO UPDATE SET data=excluded.data
       WHERE json_extract(excluded.data, '$.version') > json_extract(cache.data, '$.version')`,
      owner,
      JSON.stringify(current),
    );
    // Return the winning snapshot so a delayed response cannot roll back the UI.
    return cached() ?? current;
  }
  function accept(d: District) {
    const snapshot = save(d);
    if (snapshot.version > d.version) {
      throw Error(
        "Older server revision. Sync again or confirm a restore before resetting the cache.",
      );
    }
    return snapshot;
  }
  function resetAfterRestore() {
    db.runSync("SAVEPOINT reset_assignments");
    try {
      db.runSync("UPDATE queue SET status='restore' WHERE owner=?", owner);
      invalidate();
      db.runSync("RELEASE reset_assignments");
    } catch (error) {
      db.runSync("ROLLBACK TO reset_assignments");
      db.runSync("RELEASE reset_assignments");
      throw error;
    }
  }
  function cached(): District | undefined {
    const row = db.getAllSync<{ data: string }>(
      "SELECT data FROM cache WHERE owner=?",
      owner,
    )[0];
    if (row) return JSON.parse(row.data);
  }
  function enqueue(draft: Draft) {
    if (!["receipt", "report"].includes(draft.action))
      throw Error("Online authorization required");
    if (draft.action === "receipt") {
      // Check and insert in one statement, even across separate handles.
      db.runSync(
        `INSERT INTO queue SELECT ?,?,?,'pending'
         WHERE NOT EXISTS (SELECT 1 FROM queue WHERE owner=?
           AND json_extract(data,'$.action')='receipt'
           AND json_extract(data,'$.request_id')=?)`,
        owner,
        draft.key,
        JSON.stringify(draft),
        owner,
        draft.request_id,
      );
      return (
        db.getAllSync<{ added: number }>("SELECT changes() AS added")[0]
          .added === 1
      );
    }
    db.runSync(
      "INSERT INTO queue VALUES (?,?,?,'pending')",
      owner,
      draft.key,
      JSON.stringify(draft),
    );
    return true;
  }
  function requeue(id: string, revision: number, newKey: string) {
    const current = cached();
    const entry = pending().find(({ draft }) => draft.key === id);
    if (
      !current ||
      !entry ||
      current.version !== revision ||
      !canRequeue(entry, current) ||
      !newKey ||
      id === newKey ||
      active.has(owner)
    ) {
      throw Error("Action unavailable. Sync and review the draft again.");
    }
    // Replace the rejected command atomically. Never alter a pending retry key.
    db.runSync(
      `UPDATE queue SET id=?, data=?, status='pending'
       WHERE owner=? AND id=? AND status='stale'
       AND (SELECT json_extract(data,'$.version') FROM cache WHERE owner=?)=?`,
      newKey,
      JSON.stringify({ ...entry.draft, key: newKey, version: revision }),
      owner,
      id,
      owner,
      revision,
    );
    if (
      !db.getAllSync<{ updated: number }>("SELECT changes() AS updated")[0]
        .updated
    )
      throw Error("Action unavailable. Sync and review the draft again.");
  }
  function invalidate() {
    saveWarning();
    db.runSync("DELETE FROM cache WHERE owner=?", owner);
  }
  function discard(id: string) {
    db.runSync("DELETE FROM queue WHERE owner=? AND id=?", owner, id);
  }
  function flush(send: (draft: Draft) => Promise<number>) {
    const existing = active.get(owner);
    if (existing) return existing;
    const attempt = Promise.resolve()
      .then(() => upload(send))
      .finally(() => active.delete(owner));
    active.set(owner, attempt);
    return attempt;
  }
  async function upload(send: (draft: Draft) => Promise<number>) {
    const result = { sent: 0, rejected: 0 };
    for (const { draft, status } of pending()) {
      if (status === "conflict") continue;
      const code = await send(draft);
      if (code === 200) {
        discard(draft.key);
        result.sent++;
      } else if (code === 409 || code === 422) {
        result.rejected++;
        db.runSync(
          "UPDATE queue SET status=? WHERE owner=? AND id=?",
          code === 409 ? "stale" : "invalid",
          owner,
          draft.key,
        );
      } else throw Error("Upload paused");
    }
    return result;
  }
  return {
    pending,
    saveWarning,
    warning,
    queueWarning,
    save,
    accept,
    cached,
    invalidate,
    resetAfterRestore,
    requeue,
    enqueue,
    flush,
    discard,
  };
}

// Exercises never transmit actual device coordinates.
export async function locationAllowed(
  permission: () => Promise<{ granted: boolean }>,
) {
  try {
    return (await permission()).granted;
  } catch {
    return false;
  }
}
