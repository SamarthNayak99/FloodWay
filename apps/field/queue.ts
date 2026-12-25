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
  edges: { id: string; target: string }[];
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
    edges: d.edges,
    requests,
    deliveries: Object.fromEntries(
      requests.map((r) => [r.id, d.deliveries[r.id]]),
    ),
  };
}

export function outbox(db: Store, owner: string) {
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
    const current = assignments(d);
    db.runSync(
      "INSERT OR REPLACE INTO cache VALUES (?,?)",
      owner,
      JSON.stringify(current),
    );
    return current;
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
  async function flush(send: (draft: Draft) => Promise<number>) {
    for (const { draft, status } of pending()) {
      if (status === "conflict") continue;
      const code = await send(draft);
      if (code === 200) discard(draft.key);
      else if (code === 409 || code === 422)
        db.runSync(
          "UPDATE queue SET status='conflict' WHERE owner=? AND id=?",
          owner,
          draft.key,
        );
      else throw Error("Upload paused");
    }
  }
  return { pending, save, cached, invalidate, enqueue, flush, discard };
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
