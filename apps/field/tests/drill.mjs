import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outbox } from "../queue.ts";

const root = process.env.API_URL + "/v1/";
assert.match(root, /^http:\/\/127\.0\.0\.1:\d+\/v1\/$/);
const tokens = JSON.parse(process.env.FLOODWAY_TOKENS);
const send = (role, path, body) =>
  fetch(root + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + tokens[role],
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    redirect: "error",
  });
const read = async (role = "coordinator") =>
  (await send(role, "district")).json();
const act = async (role, action, params, version) =>
  send(role, "actions", {
    action,
    ...params,
    key: randomUUID(),
    version: version ?? (await read()).version,
  });
async function ok(role, action, params) {
  const response = await act(role, action, params);
  assert.equal(response.status, 200, action);
  return response.json();
}
const main = { request_id: "request-1" };
const other = { request_id: "other" };
await ok("coordinator", "request", {
  ...other,
  destination: "hospital",
  priority: 1,
  kits: 50,
});
await ok("coordinator", "plan", { ...main, truck_id: "truck-1" });
const plan = await ok("coordinator", "plan", { ...other, truck_id: "truck-2" });
const approvals = await Promise.all(
  [main, other].map((params) =>
    act("coordinator", "approve", params, plan.version),
  ),
);
assert.deepEqual(approvals.map((r) => r.status).sort(), [200, 409]);
assert.equal(Object.keys((await read()).reservations).length, 1);
if (approvals[1].ok) {
  await ok("coordinator", "cancel", other);
  await ok("coordinator", "approve", main);
}
const assigned = await read("driver");
assert.deepEqual(
  assigned.requests.map((r) => r.id),
  [main.request_id],
);
await ok("coordinator", "report", {
  edge_id: "service",
  warning: true,
  reason: "Simulated obstruction",
});
assert.equal(
  (await act("driver", "depart", main, assigned.version)).status,
  409,
);
await ok("driver", "depart", main);
const arrival = await ok("driver", "position", {
  ...main,
  location: "shelter-1",
});
const dir = mkdtempSync(join(tmpdir(), "field-drill-"));
let db;
function restart() {
  db?.close();
  db = new DatabaseSync(join(dir, "outbox.sqlite"));
  return outbox(
    {
      runSync: (sql, ...args) => db.prepare(sql).run(...args),
      getAllSync: (sql, ...args) => db.prepare(sql).all(...args),
    },
    "driver",
  );
}
try {
  let queue = restart();
  queue.save(arrival);
  const report = {
    action: "report",
    edge_id: "rim",
    reason: "Training",
    warning: true,
    key: randomUUID(),
    captured_at: arrival.clock,
    version: arrival.version,
  };
  const receipt = {
    ...main,
    action: "receipt",
    kits: 80,
    key: randomUUID(),
    version: arrival.version,
  };
  queue.enqueue(report);
  queue.enqueue(receipt);
  await assert.rejects(
    queue.flush(async () => {
      throw Error("Network offline");
    }),
  );
  queue = restart();
  assert.equal(queue.pending().length, 2);
  assert.equal(queue.cached().version, arrival.version);
  const upload = async (draft) =>
    (await send("driver", "actions", draft)).status;
  await assert.rejects(
    queue.flush(async (draft) => {
      assert.equal(await upload(draft), 200);
      throw Error("Response lost");
    }),
    /Response lost/,
  );
  queue = restart();
  await queue.flush(upload);
  assert.equal(queue.pending().length, 1);
  assert.equal(queue.pending()[0].status, "conflict");
  const refreshed = queue.save(await read("driver"));
  const trip = refreshed.deliveries[main.request_id];
  assert.equal(trip.state, "dispatched");
  assert.equal(trip.location, "shelter-1");
  // The operator confirms the rejected draft against the new snapshot.
  queue.discard(receipt.key);
  queue.enqueue({ ...receipt, version: refreshed.version, key: randomUUID() });
  await assert.rejects(
    queue.flush(async (draft) => {
      assert.equal(await upload(draft), 200);
      throw Error("Response lost");
    }),
    /Response lost/,
  );
  queue = restart();
  await queue.flush(upload);
  assert.deepEqual(queue.pending(), []);
  const office = await read();
  const field = queue.save(await read("driver"));
  assert.deepEqual(
    field.deliveries[main.request_id],
    office.deliveries[main.request_id],
  );
  assert.equal(office.inventory.water_kits, 40);
  assert.deepEqual(office.reservations, {});
  const events = await (await send("coordinator", "audit")).json();
  for (const reason of ["report", "receipt"])
    assert.equal(
      events.filter((e) => e.actor === "driver" && e.reason === reason).length,
      1,
    );
  console.log(
    "Passed reservation race, stale departure denial, SQLite restart, conflict review, duplicate retry and reconciliation",
  );
} finally {
  db?.close();
  rmSync(dir, { recursive: true });
}
