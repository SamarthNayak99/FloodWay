export interface Store {
  runSync(sql: string, ...args: (string | number)[]): unknown;
  getAllSync<T>(sql: string, ...args: (string | number)[]): T[];
}
export type Trip = {
  state: string;
  truck_id: string;
  location: string | null;
  remaining: string[];
  received?: number;
  outstanding?: number;
  loaded?: boolean;
};
export type District = {
  simulated: true;
  version: number;
  clock: string;
  requests: { id: string; destination: string; kits: number }[];
  deliveries: Record<string, Trip>;
  edges: { id: string; source?: string; target: string }[];
  locations?: { id: string; name: string }[];
  statuses?: Record<string, string>;
  custody_policy?: string;
  syncedAt?: number;
  vehicles: { id: string }[];
};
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
export type Entry = { draft: Draft; status: string };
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
    // Only cache the labels and direction the driver needs. Earlier cache
    // rows have neither labels nor a local sync timestamp.
    edges: (d.edges ?? []).map(({ id, source, target }) => ({
      id,
      source,
      target,
    })),
    locations: (d.locations ?? []).map(({ id, name }) => ({ id, name })),
    statuses: d.statuses,
    custody_policy: d.custody_policy,
    requests,
    deliveries: Object.fromEntries(
      requests.map((r) => [r.id, d.deliveries[r.id]]),
    ),
  };
}

const uploads = new WeakMap<Store, Map<string, Promise<Draft[]>>>();

export function outbox(db: Store, owner: string) {
  const active = uploads.get(db) ?? new Map<string, Promise<Draft[]>>();
  uploads.set(db, active);
  db.runSync(
    "CREATE TABLE IF NOT EXISTS cache(owner TEXT PRIMARY KEY,data TEXT NOT NULL)",
  );
  db.runSync(
    "CREATE TABLE IF NOT EXISTS queue(owner TEXT, id TEXT, data TEXT NOT NULL,status TEXT NOT NULL, PRIMARY KEY(owner,id))",
  );
  function pending(): Entry[] {
    return db
      .getAllSync<{ data: string; status: string }>(
        "SELECT data,status FROM queue WHERE owner=? ORDER BY rowid",
        owner,
      )
      .map((row) => ({ draft: JSON.parse(row.data), status: row.status }));
  }
  function save(d: District) {
    if (!Number.isSafeInteger(d.version) || d.version < 1)
      throw Error("Invalid assignment revision");
    const current = { ...assignments(d), syncedAt: Date.now() };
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
    // Quarantine old drafts before clearing data, even if the app exits mid-reset.
    db.runSync("UPDATE queue SET status='conflict' WHERE owner=?", owner);
    invalidate();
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
    if (
      draft.action === "receipt" &&
      pending().some(
        ({ draft: other }) =>
          other.action === "receipt" && other.request_id === draft.request_id,
      )
    )
      throw Error("Receipt already queued");
    db.runSync(
      "INSERT INTO queue VALUES (?,?,?,'pending')",
      owner,
      draft.key,
      JSON.stringify(draft),
    );
  }
  function invalidate() {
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
    const accepted: Draft[] = [];
    for (const { draft, status } of pending()) {
      if (status === "conflict") continue;
      const code = await send(draft);
      if (code === 200) {
        discard(draft.key);
        accepted.push(draft);
      } else if (code === 409 || code === 422)
        db.runSync(
          "UPDATE queue SET status='conflict' WHERE owner=? AND id=?",
          owner,
          draft.key,
        );
      else throw Error("Upload paused");
    }
    return accepted;
  }
  return {
    pending,
    save,
    accept,
    cached,
    invalidate,
    resetAfterRestore,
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
